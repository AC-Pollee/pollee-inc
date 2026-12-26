// Pollee's voting rules and record format.
//
// This file is the portable part of Pollee. It uses only standard JavaScript and
// Web Crypto: no database, no server, no packages. The same file runs in Node,
// Deno, Bun, a browser, a phone web view or a small Linux board.
//
// A poll's ledger is a list of signed entries, each holding the hash of the one
// before it. The node of the poll's constituency writes it. Every other node can
// copy it, check it, and work out the same result from it.

const text = new TextEncoder();
const { subtle } = globalThis.crypto;

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (s) => Uint8Array.from(s.match(/../g) || [], (b) => parseInt(b, 16));

// One exact text form for any value, so every platform computes the same hash.
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isSafeInteger(value)) return JSON.stringify(value);
  throw new Error('Ledger entries may only hold text, whole numbers, true/false, lists and objects');
}

export const hashOf = async (body) => hex(await subtle.digest('SHA-256', text.encode(canonical(body))));

export const createNodeKeys = async () => {
  const pair = await subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  return { privateKey: hex(await subtle.exportKey('pkcs8', pair.privateKey)), publicKey: hex(await subtle.exportKey('raw', pair.publicKey)) };
};

// Sign a piece of text with a node's key, and check a signature against a node's public key.
// Shared by the ledger and by the node protocol (core/network.js).
export async function sign(keys, message) {
  const key = await subtle.importKey('pkcs8', fromHex(keys.privateKey), 'Ed25519', false, ['sign']);
  return hex(await subtle.sign('Ed25519', key, text.encode(message)));
}
export async function verifySignature(publicKey, message, signature) {
  const key = await subtle.importKey('raw', fromHex(publicKey), 'Ed25519', false, ['verify']);
  return subtle.verify('Ed25519', key, fromHex(signature), text.encode(message));
}

export async function appendEntry(previous, body, keys) {
  const full = { ...body, v: 1, n: previous ? previous.body.n + 1 : 0, prev: previous ? previous.hash : null };
  const hash = await hashOf(full);
  return { body: full, hash, signature: await sign(keys, hash) };
}

// The voting rules, applied to one entry.
//   open:  fixes the poll's question and options.
//   cast:  replaces everything this voter cast before. Their own vote always counts.
//          A delegated vote counts only where that person has no counted vote.
//   close: states the final total. Nothing may follow it, so a cut-off copy shows.
export function applyEntry(state, body) {
  if (body.type === 'open') {
    if (state) throw new Error('A poll can only be opened once');
    return { poll: body.poll, options: body.options.map((o) => o.id), counted: new Map() };
  }
  if (state?.closed) throw new Error('An entry was added after the poll closed');
  if (body.type === 'close') {
    if (!state || body.total !== state.counted.size) throw new Error('The closing total does not match the votes');
    state.closed = true;
    return state;
  }
  if (body.type !== 'cast') throw new Error(`Unknown entry type: ${body.type}`);
  if (!state) throw new Error('A vote was recorded before the poll opened');
  if (!state.options.includes(body.option)) throw new Error('A vote was recorded for an option that does not exist');
  for (const [voter, vote] of state.counted) if (voter === body.voter || vote.by === body.voter) state.counted.delete(voter);
  state.counted.set(body.voter, { option: body.option, by: body.voter });
  for (const person of body.carried) if (!state.counted.has(person)) state.counted.set(person, { option: body.option, by: body.voter });
  return state;
}

export function tally(state) {
  const options = Object.fromEntries((state?.options || []).map((id) => [id, 0]));
  for (const { option } of state?.counted.values() || []) options[option]++;
  return { total: state?.counted.size || 0, options };
}

// Checks every hash, link and signature, then recounts from nothing.
// Throws if anything has been altered, removed or reordered. `closed` is false when the
// record has no closing entry, which means it may be incomplete.
export async function verifyLedger(entries, publicKey, pollId) {
  const key = await subtle.importKey('raw', fromHex(publicKey), 'Ed25519', false, ['verify']);
  let state = null;
  let previous = null;
  for (const [i, { body, hash, signature }] of entries.entries()) {
    if (body.v !== 1) throw new Error(`Entry ${i} uses an unknown format`);
    if (body.n !== i || body.prev !== (previous ? previous.hash : null)) throw new Error(`Entry ${i} is out of order or one is missing`);
    if (hash !== await hashOf(body)) throw new Error(`Entry ${i} has been altered`);
    if (!await subtle.verify('Ed25519', key, fromHex(signature), text.encode(hash))) throw new Error(`Entry ${i} was not signed by this node`);
    if (body.poll !== (pollId ?? entries[0].body.poll)) throw new Error(`Entry ${i} belongs to another poll`);
    state = applyEntry(state, body);
    previous = { hash };
  }
  return { ...tally(state), closed: !!state?.closed, entries: entries.length, head: previous?.hash || null };
}
