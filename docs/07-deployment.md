# Deploying Pollee, and keeping it up

How to put Pollee on a server, and what "failover" does and does not mean for a system where the
votes must never be lost or quietly changed. Companion to `05-distribution.md` (the node protocol)
and `06-candidate-platforms.md` (hardware).

## 1. A single node

One machine runs the app and its database. On a managed host (the recommendation in this project is
DigitalOcean in Sydney):

1. **Database:** a managed PostgreSQL with automated daily backups and point-in-time recovery turned
   on. This is the single most important setting — it is what lets you restore the votes.
2. **App:** the `Dockerfile` in the repo, or `npm run build` then `npm start`, with the settings from
   `.env.example` filled in. `npm run node:keys` prints the four secrets.
3. **Email:** an SMTP service, so members can confirm and reset (see README).
4. **Back up the secrets, separately from the database.** `BALLOT_SECRET` and the `NODE_*` keys are
   not in the database and cannot be regenerated: lose `BALLOT_SECRET` and members can no longer
   change votes on open polls; lose the node key and this node loses its identity in the network.

A single node is enough to demonstrate the model. It is not enough to guarantee the votes.

## 2. Two kinds of failure, two answers

Pollee does two different jobs, and they fail over differently.

### Reading and verifying closed polls — covered by the network

Every node mirrors the **sealed record** of any poll it has seen, re-checks it, and can re-serve it
(`05-distribution.md`). So a closed poll's result does not depend on the node that ran it:

- `resolveLedger` (in the app) and `core/verify-poll.js` both take **several node addresses** and use
  the first that serves a record which still verifies. A dead or tampering node is skipped.
- So: run at least two nodes — for example the constituency's node in Sydney and a **checking node**
  elsewhere (an old PC, a Raspberry Pi, or a BinaryLane server in Perth) that syncs every few minutes.
  If the main node goes down, closed-poll results are still served and independently verifiable from
  the checking node. Point readers and auditors at both addresses.

This is real, lawful, cheap high-availability for the part that matters most: the published,
verifiable record.

### Taking votes — needs database replication

Accepting **new** votes is a write to one constituency's database. A checking node cannot stand in
for it: only the node that holds a constituency's key and database may write its ballots. To keep
*voting* available through a machine failure you need the database itself to fail over:

- **Recommended:** a managed PostgreSQL with a **standby node** (DigitalOcean, and the other managed
  providers, offer this). The standby keeps a live copy; if the primary dies, it is promoted
  automatically, and the app reconnects. This is the standard, well-understood path, and it keeps the
  append-only ballot guarantees intact because it is one logical database.
- **Warm app standby:** run a second copy of the app process against the same managed database, behind
  the host's load balancer, so a crash of one app process is invisible. (The database, not the app, is
  the thing that must not be lost.)
- **Do not** try to make two independent nodes both accept votes for the same constituency and merge
  them later. Split-brain writing would break the "one counted ballot per person" guarantee. Write
  availability comes from database replication under one node, not from two nodes writing.

### What is deliberately not automated

- Promoting a checking node to *become* the constituency's writing node (taking over its key and
  accepting votes) is not automatic, and should not be: handing over the signing identity is a
  decision for people, not a timeout. The pieces are here — a checking node already holds every sealed
  record — but the key handover stays manual.

## 3. A worked setup

- **Node 1 (primary, Sydney):** app + managed Postgres **with a standby** + daily backups. Takes
  votes, runs discussions. `PUBLIC_URL` set, `NODE_NAME` e.g. "Pollee Sydney".
- **Node 2 (checking, Perth or an old PC):** app + its own small database, `PEERS` pointing at Node 1,
  `SYNC_MINUTES=5`. Mirrors and re-verifies every sealed poll. Serves and verifies results if Node 1
  is down.
- Auditors run `node core/verify-poll.js https://sydney,https://perth <poll> <key>` — either node
  answers.

That gives: votes protected by database backups and a standby; results protected by independent
mirrors; and the whole thing still demonstrably one portable codebase.
