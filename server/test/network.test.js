import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://pollee:pollee@localhost:5432/pollee_test';
process.env.PUBLIC_URL = 'http://me.example';
if (!/test/.test(new URL(process.env.DATABASE_URL).pathname)) throw new Error('Tests erase their database, so its name must contain "test"');
const { migrate, pool, query, one } = await import('../src/db.js');
const { app } = await import('../src/app.js');
const { config } = await import('../src/config.js');
const network = await import('../src/network.js');
const { createNodeKeys, appendEntry } = await import('../../core/ledger.js');
const { makeAttestation, readAttestation } = await import('../../core/network.js');

before(() => migrate());
beforeEach(async () => { await query('drop schema public cascade'); await query('create schema public'); await migrate(); });
after(() => pool.end());

const uuid = (n) => `${n.toString(16).padStart(8, '0')}-0000-8000-a000-000000000000`;
// Build a valid sealed ledger signed by `keys` for `poll`, voting the given options in order.
async function sealedLedger(keys, poll, votes) {
  let head = null; const entries = [];
  const add = async (b) => { head = await appendEntry(head, { poll, ...b }, keys); entries.push(head); };
  await add({ type: 'open', title: 'Repair the roof?', options: [{ id: '1', label: 'Yes' }, { id: '2', label: 'No' }, { id: 'rts', label: 'RTS' }] });
  for (const [i, option] of votes.entries()) await add({ type: 'cast', voter: `k${i}`, option, carried: [], at: '2026-11-02T01:00:00Z' });
  await add({ type: 'close', total: votes.length });
  return entries;
}

// A fake peer node: serves the node-protocol GET endpoints from memory, over an injectable fetch.
function fakePeer({ keys, polls = [], attestations = [], peers = [] }) {
  const routes = {
    '/api/node': { protocol: 'pollee-ledger/1', public_key: keys.publicKey, url: 'http://peer.example', name: 'Peer' },
    '/api/net/peers': peers,
    '/api/net/polls': polls.map((p) => ({ poll: p.poll, origin: keys.publicKey, head: p.entries.at(-1).hash })),
    '/api/net/attestations': attestations,
  };
  const ledgers = Object.fromEntries(polls.map((p) => [p.poll, { public_key: keys.publicKey, entries: p.entries }]));
  return async (url) => {
    const path = url.replace('http://peer.example', '');
    const led = path.match(/^\/api\/ledger\/(.+)$/);
    const payload = led ? ledgers[led[1]] : routes[path];
    return { ok: payload !== undefined, status: payload === undefined ? 404 : 200, json: async () => payload };
  };
}
const req = async (method, path, data) => {
  const res = await app.request(`/api${path}`, { method, body: data && JSON.stringify(data), headers: data ? { 'content-type': 'application/json' } : {} });
  return { status: res.status, data: await res.json() };
};

test('a node seals its own closed polls and attests the result', async () => {
  const { rows: [poll] } = await query(`insert into records (entity, data) values ('Poll', $1) returning *`,
    [{ title: 'Roof?', options: [{ id: '1', label: 'Yes' }, { id: '2', label: 'No' }, { id: 'rts', label: 'RTS' }], status: 'closed' }]);
  await network.attestOwn();
  assert.equal((await one(`select body->>'type' as t from ledger where poll_id = $1 order by n desc limit 1`, [poll.id])).t, 'close');
  const att = await one('select body from attestations where poll_id = $1 and by = $2', [poll.id, config.nodeKeys.publicKey]);
  assert.equal(att.body.origin, config.nodeKeys.publicKey);
  const ag = await network.agreementFor(poll.id);
  assert.deepEqual([ag.agreed, ag.nodes], [true, 1]);
});

test('sync pulls a peer record, checks it, mirrors it and attests it', async () => {
  const peerKeys = await createNodeKeys();
  const poll = uuid(1);
  const entries = await sealedLedger(peerKeys, poll, ['1', '1', '2']); // 2 Yes, 1 No
  const peerAtt = await makeAttestation(peerKeys, { poll, origin: peerKeys.publicKey, result: { head: entries.at(-1).hash, total: 3, options: { 1: 2, 2: 1 }, closed: true, entries: entries.length } });
  const fetchImpl = fakePeer({ keys: peerKeys, polls: [{ poll, entries }], attestations: [peerAtt] });

  const summary = await network.syncOnce({ fetchImpl, peers: ['http://peer.example'] });
  assert.deepEqual([summary.peers, summary.mirrored], [1, 1]);
  const mirror = await one('select * from mirrors where poll_id = $1', [poll]);
  assert.deepEqual([mirror.total, mirror.options], [3, { 1: 2, 2: 1, rts: 0 }]);
  assert.equal((await one('select public_key, name from peers')).name, 'Peer');
  // We now hold our own attestation (we recomputed it) plus the peer's, and they agree.
  const ag = await network.agreementFor(poll);
  assert.deepEqual([ag.agreed, ag.nodes, ag.claims[0].nodes], [true, 2, 2]);
  // And we can re-serve the mirrored record to the next node.
  assert.deepEqual((await req('GET', `/ledger/${poll}`)).data.entries.length, entries.length);
});

test('a tampered peer record is refused, not mirrored', async () => {
  const peerKeys = await createNodeKeys();
  const poll = uuid(2);
  const entries = await sealedLedger(peerKeys, poll, ['1', '2']);
  entries[1].body.option = entries[1].body.option === '1' ? '2' : '1'; // flip a vote after signing
  const summary = await network.syncOnce({ fetchImpl: fakePeer({ keys: peerKeys, polls: [{ poll, entries }] }), peers: ['http://peer.example'] });
  assert.equal(summary.mirrored, 0);
  assert.equal(await one('select 1 from mirrors where poll_id = $1', [poll]), null);
});

test('a forged attestation is rejected', async () => {
  const [good, forger] = [await createNodeKeys(), await createNodeKeys()];
  const poll = uuid(3);
  const real = await makeAttestation(good, { poll, origin: good.publicKey, result: { head: 'abc', total: 1, options: { 1: 1 }, closed: true, entries: 3 } });
  const forged = { body: { ...real.body, total: 999 }, signature: real.signature }; // changed after signing
  assert.equal((await req('POST', '/net/attestations', forged)).status, 400);
  assert.equal((await req('POST', '/net/attestations', real)).status, 200);
  assert.equal((await one('select total from attestations where poll_id = $1', [poll])).total, 1);
});

test('two nodes claiming different results for one poll show as divergence', async () => {
  const [x, y] = [await createNodeKeys(), await createNodeKeys()];
  const poll = uuid(4);
  const origin = (await createNodeKeys()).publicKey;
  const make = (keys, head, total) => makeAttestation(keys, { poll, origin, result: { head, total, options: { 1: total }, closed: true, entries: 3 } });
  await req('POST', '/net/attestations', await make(x, 'headAAA', 2));
  await req('POST', '/net/attestations', await make(y, 'headBBB', 5)); // disagrees
  const ag = await network.agreementFor(poll);
  assert.deepEqual([ag.agreed, ag.nodes, ag.claims.length], [false, 2, 2]);
});

test('the node advertises itself and what it can serve', async () => {
  const node = (await req('GET', '/node')).data;
  assert.deepEqual([node.protocol, node.url], ['pollee-ledger/1', 'http://me.example']);
  const { rows: [poll] } = await query(`insert into records (entity, data) values ('Poll', $1) returning *`,
    [{ title: 'X', options: [{ id: '1', label: 'Y' }, { id: '2', label: 'N' }, { id: 'rts', label: 'R' }], status: 'closed' }]);
  await network.attestOwn();
  const servable = (await req('GET', '/net/polls')).data;
  assert.equal(servable.find((p) => p.poll === poll.id).origin, config.nodeKeys.publicKey);
  const desc = (await req('GET', '/net/descriptor')).data;
  assert.equal(desc.body.public_key, config.nodeKeys.publicKey);
});

test('a closed poll self-attests on first view and counts independent checks', async () => {
  const { rows: [poll] } = await query(`insert into records (entity, data) values ('Poll', $1) returning *`,
    [{ title: 'Roof?', options: [{ id: '1', label: 'Yes' }, { id: '2', label: 'No' }, { id: 'rts', label: 'RTS' }], status: 'closed' }]);
  // First look seals and attests it with this node's own key: signed, but not yet independent.
  let ag = (await req('GET', `/net/agreement/${poll.id}`)).data;
  assert.deepEqual([ag.agreed, ag.nodes, ag.independent], [true, 1, 0]);
  // A different node attests the same record -> now independently verified.
  const other = await createNodeKeys();
  const head = (await one('select hash from ledger where poll_id = $1 order by n desc limit 1', [poll.id])).hash;
  await req('POST', '/net/attestations', await makeAttestation(other, { poll: poll.id, origin: config.nodeKeys.publicKey, result: { head, total: 0, options: { 1: 0, 2: 0, rts: 0 }, closed: true, entries: 2 } }));
  ag = (await req('GET', `/net/agreement/${poll.id}`)).data;
  assert.deepEqual([ag.agreed, ag.nodes, ag.independent], [true, 2, 1]);
});

test('gossip: a node announces itself and is remembered; a forged descriptor is refused', async () => {
  const other = await createNodeKeys();
  const { makeDescriptor } = await import('../../core/network.js');
  const desc = await makeDescriptor(other, { url: 'http://peer.example', name: 'Peer' });
  assert.equal((await req('POST', '/net/peers', desc)).status, 200);
  assert.equal((await one('select name from peers where public_key = $1', [other.publicKey])).name, 'Peer');
  const forged = { body: { ...desc.body, url: 'http://evil.example' }, signature: desc.signature };
  assert.equal((await req('POST', '/net/peers', forged)).status, 400);
  assert.equal((await one('select url from peers where public_key = $1', [other.publicKey])).url, 'http://peer.example');
});

test('failover read: skips a dead node, then a tampering node, and returns a good record', async () => {
  const origin = await createNodeKeys();
  const poll = uuid(7);
  const entries = await sealedLedger(origin, poll, ['1', '2', '1']);
  const tampered = structuredClone(entries); tampered[1].signature = tampered[2].signature;

  const fetchImpl = async (url) => {
    if (url.startsWith('http://dead')) throw new Error('connection refused');
    if (url.startsWith('http://liar')) return { ok: true, status: 200, json: async () => ({ public_key: origin.publicKey, entries: tampered }) };
    if (url.startsWith('http://good')) return { ok: true, status: 200, json: async () => ({ public_key: origin.publicKey, entries }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const got = await network.resolveLedger({ pollId: poll, fetchImpl, urls: ['http://dead', 'http://liar', 'http://good'] });
  assert.deepEqual([got.source, got.result.total, got.result.options], ['http://good', 3, { 1: 2, 2: 1, rts: 0 }]);
  await assert.rejects(network.resolveLedger({ pollId: poll, fetchImpl, urls: ['http://dead', 'http://liar'] }), /No reachable node/);
});

test('failover read: serves our own mirror with no peer reachable at all', async () => {
  const origin = await createNodeKeys();
  const poll = uuid(8);
  const entries = await sealedLedger(origin, poll, ['1']);
  await network.syncOnce({ fetchImpl: fakePeer({ keys: origin, polls: [{ poll, entries }] }), peers: ['http://peer.example'] });
  const down = async () => { throw new Error('everything is down'); };
  const got = await network.resolveLedger({ pollId: poll, fetchImpl: down, urls: ['http://anything'] });
  assert.deepEqual([got.source, got.result.total], ['local', 1]);
});

test('an unreachable peer is marked failed and sorts last', async () => {
  await query(`insert into peers (public_key, url, name) values ('k1', 'http://up.example', 'Up'), ('k2', 'http://down.example', 'Down')`);
  const fetchImpl = async (url) => {
    if (url.startsWith('http://down')) throw new Error('refused');
    return { ok: true, status: 200, json: async () => (url.endsWith('/api/node') ? { public_key: 'k1', url: 'http://up.example', name: 'Up' } : []) };
  };
  await network.syncOnce({ fetchImpl, peers: ['http://up.example', 'http://down.example'] });
  assert.ok((await one(`select fails from peers where url = 'http://down.example'`)).fails >= 1);
  assert.equal((await one(`select fails from peers where url = 'http://up.example'`)).fails, 0);
});
