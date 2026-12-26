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

## Limits today

- A constituency's node could still refuse a vote, or invent members. Checking proves the record was not changed after
  signing. It does not prove who the members are. That needs the identity work in *Democracy Now* section 3.7.
- Whoever holds both a node's database and its `BALLOT_SECRET` could match votes to members. Keep them apart.
- Nodes do not yet find each other, copy records automatically, or take over when one fails.
- A full node needs PostgreSQL. Small boards will want a lighter store.
- Record format `v: 1` is simpler than `03-record-format.md`: it holds no name, account or payment, because the 55c
  layer is suspended and names beside choices would break ballot secrecy. The two need reconciling.
