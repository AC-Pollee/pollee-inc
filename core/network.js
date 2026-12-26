// Pollee's node protocol.
//
// A node is one running copy of Pollee. Each poll is written and signed by one node — its
// constituency's. Every other node can copy that poll's signed record (core/ledger.js), check
// it, recount it, and then publish a signed ATTESTATION: "I am node X; I verified the record
// that node Y signed for poll P; its head is H and its result is T."
//
// When many nodes attest the same poll and all name the same head and result, the result is
// confirmed by parties who do not trust each other. When they disagree, that is visible at
// once. That is the whole point of distributing Pollee: no single node has to be believed.
//
// Like core/ledger.js this file is plain JavaScript and Web Crypto — no database, no server,
// no packages — so it runs on any node, from a phone to a constituency server.

import { canonical, sign, tally, verifyLedger, verifySignature } from './ledger.js';

const nowHour = () => `${new Date().toISOString().slice(0, 13)}:00Z`;

// A node's self-description: who it is (public key), where to reach it (url), signed by itself.
// The signature proves the node with this key claims this url — nothing more; trust in what a
// node serves always comes from the ledger and attestation signatures below, never the url.
export async function makeDescriptor(keys, { url, name = '' }) {
  const body = { v: 1, type: 'node', public_key: keys.publicKey, url, name, at: nowHour() };
  return { body, signature: await sign(keys, canonical(body)) };
}
export async function readDescriptor(descriptor) {
  const b = descriptor?.body;
  if (b?.type !== 'node' || b.v !== 1 || !b.public_key || !b.url) throw new Error('not a node descriptor');
  if (!await verifySignature(b.public_key, canonical(b), descriptor.signature)) throw new Error('descriptor signature invalid');
  return b;
}

// An attestation. `result` is what verifyLedger returned for the poll (head, total, options,
// closed, entries). `origin` is the public key that signed the ledger. Signed by this node.
export async function makeAttestation(keys, { poll, origin, result }) {
  const body = {
    v: 1, type: 'attestation', by: keys.publicKey, poll, origin,
    head: result.head, total: result.total, options: result.options, closed: result.closed, entries: result.entries, at: nowHour(),
  };
  return { body, signature: await sign(keys, canonical(body)) };
}
export async function readAttestation(attestation) {
  const b = attestation?.body;
  if (b?.type !== 'attestation' || b.v !== 1 || !b.by || !b.poll || !b.origin || !b.head) throw new Error('not an attestation');
  if (!await verifySignature(b.by, canonical(b), attestation.signature)) throw new Error('attestation signature invalid');
  return b;
}

// Verify a ledger, then attest it in one step. Throws if the ledger is not sound, so a node
// never attests a record it has not checked itself.
export async function checkAndAttest(keys, { poll, origin, entries }) {
  const result = await verifyLedger(entries, origin, poll);
  return { result, attestation: await makeAttestation(keys, { poll, origin, result }) };
}

// Given attestations for one poll, group them by what they claim (which ledger, which head,
// which total). One group means everyone agrees. More than one means a node is serving, or
// vouching for, a different record from the others — a tamper or equivocation signal.
export function agreement(attestations) {
  const groups = new Map();
  for (const a of attestations) {
    const key = `${a.origin}|${a.head}|${a.total}`;
    if (!groups.has(key)) groups.set(key, { origin: a.origin, head: a.head, total: a.total, options: a.options, closed: a.closed, by: new Set() });
    groups.get(key).by.add(a.by);
  }
  const list = [...groups.values()].map((g) => ({ ...g, by: [...g.by].sort(), nodes: g.by.size })).sort((x, y) => y.nodes - x.nodes);
  return { agreed: list.length <= 1, nodes: new Set(attestations.map((a) => a.by)).size, claims: list };
}

export { tally };
