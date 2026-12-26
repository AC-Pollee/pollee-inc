// The node protocol on the server: keep our own results attested, learn about other nodes,
// mirror their sealed poll records after checking them, and collect everyone's attestations.
// The rules and signatures live in core/network.js; this file is the plumbing and storage.
import { agreement, makeDescriptor, readAttestation, readDescriptor, makeAttestation } from '../../core/network.js';
import { verifyLedger } from '../../core/ledger.js';
import { config } from './config.js';
import { one, query, transaction } from './db.js';
import { fail } from './errors.js';
import { sealIfClosed } from './votes.js';

const ME = () => config.nodeKeys.publicKey;
const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export const descriptor = () => makeDescriptor(config.nodeKeys, { url: config.publicUrl, name: config.nodeName });

// Peers we have heard of, plus ourself and the seed peers from settings, as plain hints.
export async function listPeers() {
  const { rows } = await query('select public_key, url, name from peers order by last_seen desc nulls last');
  return [{ public_key: ME(), url: config.publicUrl, name: config.nodeName }, ...rows];
}
async function rememberPeer({ public_key: key, url, name = '' }) {
  if (!key || key === ME() || !/^https?:\/\/[^\s]+$/i.test(url || '')) return;
  await query(`insert into peers (public_key, url, name, last_seen) values ($1, $2, $3, now())
    on conflict (public_key) do update set url = excluded.url, name = excluded.name, last_seen = now()`, [key, url.replace(/\/$/, ''), String(name).slice(0, 100)]);
}

// Sealed poll records this node can serve: our own closed polls, and everything we have mirrored.
export async function servablePolls() {
  const { rows: local } = await query(`select poll_id, hash as head from (
      select distinct on (poll_id) poll_id, hash, body->>'type' as t from ledger order by poll_id, n desc
    ) s where t = 'close'`);
  const { rows: mirrored } = await query('select poll_id, origin, head from mirrors');
  return [
    ...local.map((r) => ({ poll: r.poll_id, origin: ME(), head: r.head })),
    ...mirrored.map((r) => ({ poll: r.poll_id, origin: r.origin, head: r.head })),
  ];
}

// Serve a poll's sealed record: our own (via votes.pollLedger), else a mirror.
export async function serveLedger(pollLedger, user, pollId) {
  try {
    return await pollLedger(user, pollId);
  } catch (error) {
    if (error.status !== 404) throw error;
    const m = UUID.test(pollId || '') && await one('select origin, entries from mirrors where poll_id = $1 limit 1', [pollId]);
    if (!m) fail(404, 'Poll not found');
    return { public_key: m.origin, entries: m.entries };
  }
}

export async function listAttestations(pollId) {
  const { rows } = pollId && UUID.test(pollId)
    ? await query('select body, signature from attestations where poll_id = $1', [pollId])
    : await query('select body, signature from attestations order by at desc limit 500');
  return rows.map((r) => ({ body: r.body, signature: r.signature }));
}

// How much agreement there is on a poll: every attestation we hold, grouped by what it claims.
// Make sure this node has attested a local, sealed poll, so a single deployment shows its own
// signed result even before any peer has checked it.
export async function ensureOwnAttestation(pollId) {
  if (!UUID.test(pollId || '')) return;
  if (await one('select 1 from attestations where poll_id = $1 and by = $2', [pollId, ME()])) return;
  if (!await one(`select 1 from records where entity = 'Poll' and id = $1`, [pollId])) return; // not ours
  if (!await sealIfClosed(pollId)) return;
  const entries = (await query('select body, hash, signature from ledger where poll_id = $1 order by n', [pollId])).rows;
  const result = await verifyLedger(entries, ME(), pollId).catch(() => null);
  if (result?.closed) await storeAttestation(await makeAttestation(config.nodeKeys, { poll: pollId, origin: ME(), result }));
}

export async function agreementFor(pollId) {
  if (!UUID.test(pollId || '')) fail(404, 'Poll not found');
  await ensureOwnAttestation(pollId).catch((error) => console.error('self-attest failed:', error.message));
  const { rows } = await query('select body from attestations where poll_id = $1', [pollId]);
  const bodies = rows.map((r) => r.body);
  // "Independent" = nodes other than the one that signed the ledger confirming it.
  const independent = new Set(bodies.filter((b) => b.by !== b.origin).map((b) => b.by)).size;
  return { ...agreement(bodies), independent };
}

async function storeAttestation(att) {
  const b = await readAttestation(att);
  await query(`insert into attestations (poll_id, by, origin, head, total, options, closed, at, body, signature)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    on conflict (poll_id, by) do update set origin = excluded.origin, head = excluded.head, total = excluded.total,
      options = excluded.options, closed = excluded.closed, at = excluded.at, body = excluded.body, signature = excluded.signature
    where excluded.at >= attestations.at`,
    [b.poll, b.by, b.origin, b.head, b.total, b.options, b.closed, b.at, att.body, att.signature]);
  return b;
}
// Accept an attestation sent by a peer. Rejected unless its signature is valid.
export const ingestAttestation = (att) => storeAttestation(att).then(() => ({ ok: true }), (error) => fail(400, error.message));

// Check a ledger pulled from a peer; if sound, mirror it and record our own attestation of it.
async function ingestLedger(pollId, origin, entries) {
  if (origin === ME()) return; // our own record; we already have it
  const result = await verifyLedger(entries, origin, pollId); // throws if tampered or incomplete
  if (!result.closed) return; // we only mirror sealed records
  await transaction(async (db) => {
    await db.query(`insert into mirrors (poll_id, origin, entries, head, total, options, closed)
      values ($1,$2,$3,$4,$5,$6,$7)
      on conflict (poll_id, origin) do update set entries = excluded.entries, head = excluded.head,
        total = excluded.total, options = excluded.options, closed = excluded.closed, verified_at = now()`,
      [pollId, origin, JSON.stringify(entries), result.head, result.total, result.options, result.closed]);
  });
  await storeAttestation(await makeAttestation(config.nodeKeys, { poll: pollId, origin, result }));
  return result;
}

// Seal our closed polls and attest our own results, so peers can collect them.
export async function attestOwn() {
  const { rows } = await query(`select id from records where entity = 'Poll'
    and (data->>'status' = 'closed' or (data->>'end_date' is not null and (data->>'end_date')::timestamptz <= now()))`);
  let attested = 0;
  for (const { id } of rows) {
    if (!await sealIfClosed(id)) continue;
    const entries = (await query('select body, hash, signature from ledger where poll_id = $1 order by n', [id])).rows;
    const result = await verifyLedger(entries, ME(), id).catch(() => null);
    if (result?.closed) { await storeAttestation(await makeAttestation(config.nodeKeys, { poll: id, origin: ME(), result })); attested++; }
  }
  return attested;
}

const peerUrls = async () => [...new Set([...config.peers, ...(await query('select url from peers')).rows.map((r) => r.url)].map((u) => u.replace(/\/$/, '')).filter((u) => u !== config.publicUrl))];

// One pass over every known peer: learn who they know, pull records we are missing, check and
// mirror them, and collect their attestations. Pure HTTP reads; nothing here is trusted until
// a signature or a ledger checks out. `fetchImpl` is injectable for testing.
export async function syncOnce({ fetchImpl = fetch, peers } = {}) {
  await attestOwn().catch((error) => console.error('self-attest failed:', error.message));
  const summary = { peers: 0, mirrored: 0, attestations: 0, errors: [] };
  const get = async (base, path) => {
    const res = await fetchImpl(`${base}${path}`, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`${path} -> ${res.status}`);
    return res.json();
  };
  const have = new Map((await query('select poll_id, origin, head from mirrors')).rows.map((r) => [`${r.poll_id}|${r.origin}`, r.head]));
  for (const base of peers || await peerUrls()) {
    try {
      await rememberPeer({ ...(await get(base, '/api/node')), url: base });
      summary.peers++;
      for (const hint of await get(base, '/api/net/peers').catch(() => [])) await rememberPeer(hint).catch(() => {});
      for (const p of await get(base, '/api/net/polls').catch(() => [])) {
        if (!UUID.test(p.poll || '') || p.origin === ME() || have.get(`${p.poll}|${p.origin}`) === p.head) continue;
        const led = await get(base, `/api/ledger/${p.poll}`).catch(() => null);
        if (led?.entries && await ingestLedger(p.poll, led.public_key, led.entries).then(() => true, () => false)) summary.mirrored++;
      }
      for (const att of await get(base, '/api/net/attestations').catch(() => [])) if (await storeAttestation(att).then(() => true, () => false)) summary.attestations++;
    } catch (error) { summary.errors.push(`${base}: ${error.message}`); }
  }
  return summary;
}
