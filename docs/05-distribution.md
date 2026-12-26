# Running Pollee across many devices

Pollee is built so that no single machine, host or vendor is needed to know a poll's result.

## The parts

| Part | What it is | Where it can run |
|---|---|---|
| `core/ledger.js` | Voting rules, record format, signing and checking. Standard JavaScript, no packages | Anything with a modern JavaScript engine and Web Crypto Ed25519: Node, browsers, Linux boards |
| `core/budget.js` | Budget cycle rules (section 3.12.3): the envelope, checks and funding line | The same |
| `server/` + `dist/` | A full node: sign-in, polls, voting, the app | Any machine with Node 22 and PostgreSQL |
| `core/verify-poll.js` | A checking node: copies a closed poll's record and recounts it | Anything with Node 22 |

## Who decides what

This follows `02-architecture.md`. Each poll has one writing node, the node of its constituency, which signs every
entry. Other nodes copy, check and recount. There is no network-wide vote on what is true, so no mining and no token.

Every entry holds the hash of the one before it. The last states the final total. Changing, removing or reordering
anything shows up in the check.

## What is published, and when

`GET /api/ledger/<poll id>` opens to everyone when the poll closes, and that seals the poll. Entries hold a keyed code in
place of the voter, different for every poll. `GET /api/node` gives the node's public key.

## The node protocol

Turning one server into a network (`core/network.js`, `server/src/network.js`). Everything here is
signed; nothing is trusted because of where it came from.

- **Identity.** Each node has an Ed25519 key. `GET /api/node` gives its key, URL and name; `GET
  /api/net/descriptor` gives the same, signed.
- **Discovery (gossip).** A node starts from a seed list of peer URLs (`PEERS`), announces itself to
  each (signed, via `POST /api/net/peers`), and both reads and passes on the peers it knows, so the
  network discovers itself from any starting point. A peer URL is only a hint — a bad one can waste
  time, never forge a result, because trust rests on the signatures below. Unreachable peers are
  marked and tried last.
- **Mirroring.** `GET /api/net/polls` lists the sealed records a node can serve (its own and ones it
  has mirrored). A node pulls any it lacks from `GET /api/ledger/:poll`, runs `verifyLedger` over
  every hash, link and signature, and only then stores a copy and re-serves it. A tampered or
  incomplete record is refused.
- **Attestation.** After checking a record, a node signs an attestation: "I (node X) verified the
  record node Y signed for poll P; its head is H and its result is T." Attestations travel between
  nodes via `GET`/`POST /api/net/attestations`, pushed on every sync pass so results spread.
- **Agreement.** `GET /api/net/agreement/:poll` groups every attestation a node holds by what it
  claims. One group means independent nodes agree on the result. More than one means a node is
  serving or vouching for a different record — a tamper or equivocation signal, visible to all.

Run one pass with `npm run sync` (needs `PEERS` set), or set `SYNC_MINUTES` to keep a node syncing
in the background. A node seals and attests its own closed polls automatically before each pass.

## Limits today

- A constituency's node could still refuse a vote, or invent members. Checking proves the record was not changed after
  signing. It does not prove who the members are. That needs the identity work in *Democracy Now* section 3.7.
- Whoever holds both a node's database and its `BALLOT_SECRET` could match votes to members. Keep them apart.
- Nodes find each other by gossip (announcing themselves and passing on peers they know), mirror and
  attest each other's sealed records, and failover for reads is covered (`resolveLedger`, and
  `verify-poll` across several nodes). Write failover (taking votes through a machine loss) relies on
  database replication, not app code — see `07-deployment.md`. Promoting a checking node to a writing
  node stays a manual decision.
- A full node needs PostgreSQL. Small boards will want a lighter store.
- Record format `v: 1` is simpler than `03-record-format.md`: it holds no name, account or payment, because the 55c
  layer is suspended and names beside choices would break ballot secrecy. The two need reconciling.
