# Pollee Inc

**Real Democracy, one transaction at a time.**

Pollee is a real-time democratic participation platform. Members vote on polls, debate issues in discussion boards, delegate their vote to trusted peers, and earn reputation for constructive participation. A layered hierarchy of moderators — Infomarians, Constituency Managers (Franchise Managers), and a Master Franchiser — keeps the conversation civil and the process trustworthy.

---

## Live App

The app is published at **https://pollee-app.base44.app** (custom domain: **https://pollee-app.org**). That is still the earlier Base44 version.

---

## User Manual

The complete, role-by-role user manual lives in **[USER_MANUAL.md](./USER_MANUAL.md)**. It covers every role and feature:

1. Everyone — Shared Features
2. Members & Voters
3. Public Participants
4. Junior Members (12–17)
5. Infomarians
6. Constituency Managers (Franchise Managers)
7. Master Franchiser
8. Super Admin
9. Account & Registration
10. Reputation System
11. Glossary

Most users only need to read the section for their own role, plus the shared "Everyone" section at the top.

---

## Architecture

A React app, a small Node server and PostgreSQL. The voting rules sit in `core/`, which depends on nothing and can run on
other devices: see [docs/05-distribution.md](./docs/05-distribution.md).

| Folder | Contents |
|---|---|
| `core/` | Voting rules, signed poll records and budget cycle rules |
| `server/` | Sign-in, polls, voting, messages, moderation, files, permissions, database |
| `src/` | The app |
| `base44/` | The old server functions, kept for reference. Not used by this version |

### Run it locally

Needs Node 22 and PostgreSQL 14 or later.

```sh
createuser pollee --pwprompt        # password: pollee
createdb pollee --owner pollee
npm install
npm run seed                        # made-up members and polls
npm run server                      # in one terminal
npm run dev                         # in another, then open http://localhost:5173
```

Emails are printed in the server's terminal until `SMTP_URL` is set. `npm test` needs a second database, `pollee_test`.

### Put it on a server

Copy `.env.example`, fill it in with `npm run node:keys`, then `npm run build` and `npm start`, or use the `Dockerfile`.
Register in the app, then run `npm run make-admin -- you@example.org`.

### Move the data out of Base44

1. Export every table as CSV, plus App Users, into one folder. Name each file after its table: `Poll.csv`, `Vote.csv`,
   `User.csv`. Do not open or re-save them in a spreadsheet, which can damage IDs and dates.
2. Set `DATABASE_URL` and the four secrets to those of the new, empty Pollee.
3. `npm run import -- path/to/folder` checks everything and saves nothing.
4. `npm run import -- path/to/folder --apply` does it, all or nothing. Then delete the CSV files.

It shows counts, never how anyone voted. Passwords, uploaded files and bank details do not come across. Members choose a new
password with "Forgot password".

### Optional services

Each is off until its settings are filled in. The app hides what is not set up.

| Setting | Turns on |
|---|---|
| `AI_API_KEY` | Translation and the conflict-of-interest scan, using Claude |
| `AI_URL`, `AI_MODEL` | The same, using any chat-completions server, including one on your own hardware |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in. Redirect address: `APP_URL/api/auth/google/callback` |
| `COMMENT_SHARING=true` | Sharing a comment with another member, if its author agrees |
| `BOARD_EMAIL` | Where board-level incident reports go. Otherwise, all administrators |

### Joining nodes into a network

A single server works alone. To make several nodes check each other (see
[docs/05-distribution.md](./docs/05-distribution.md)):

| Setting | Does |
|---|---|
| `PUBLIC_URL` | Where other nodes reach this one |
| `NODE_NAME` | A friendly name other nodes show |
| `PEERS` | Comma-separated URLs of nodes to sync with |
| `SYNC_MINUTES` | Sync automatically this often (0 = only when you run `npm run sync`) |

`npm run sync` does one pass now: pull each peer's sealed records, re-verify them, mirror them, and
collect everyone's attestations. `NODE_PRIVATE_KEY`/`NODE_PUBLIC_KEY` are this node's identity — keep
them, and keep them secret.

### Not moved

- **Payments:** suspended until the Association is formalised.
- **Discord, Facebook and Bluesky posting, and Google Drive policy sync:** the old server code had no screen that used the
  social posting. Both need accounts connected to Pollee.

### Conduct rules in the code

First strike: no comments or messages for 24 hours. Second: 7 days. Third: no comments or messages. A suspended member can
still vote, read, and appeal from the Report page. Revoking a strike removes its effect.

Members under 18 and adults cannot find or message each other. Moderators can message anyone.

Before real members join: encrypt stored bank details, or stop collecting them while payments are suspended.

### Key Concepts

- **Poll** — a question put to members for a vote (Yes / No / RTS).
- **Constituency (Franchise)** — a geographic unit (by postcode) that owns polls and has its own Infomarians and bank accounts.
- **Infomarian** — a front-line moderator assigned to one or more constituencies, holding a moderation level (local, state, or federal).
- **Constituency Manager (Franchise Manager)** — owns a single constituency and manages its Infomarians and polls.
- **Master Franchiser** — oversees all constituencies, Infomarians, and polls platform-wide.
- **Declaration of Interest** — a disclosure of potential conflicts, required of Infomarians and scanned by AI before poll assignment.
- **Reputation** — a score reflecting a member's contribution; influences privileges and standing.
- **Budget** — a proposal's costed line items and an audited envelope, entered by Infomarians or nominated editors.

### Data Model

Core entities include `Poll`, `Vote`, `Comment`, `Clap`, `Delegation`, `Infomarian`, `Franchise`, `Conversation`, `Message`, `ContentLibraryItem`, `ContentFolder`, `DiscussionEvidence`, `IncidentReport`, `ShareRequest`, and the constitutional budget cycle entities (`Cycle`, `Measure`, `Costing`, `Result`, `ConstitutionalSettings`).

### Integrations

- **Stripe** — payment processing for the $0.55 AUD vote-binding transaction.
- **Google Drive** — policy document sync (changes detected via webhook and surfaced for review).
- **Discord, Facebook, Bluesky** — social channel integrations.
- **Email** — transactional emails (confirmation codes, comment-share consent requests, account confirmation).

---

## License

All Pollee content is licensed under **Creative Commons BY-NC-ND 4.0**.

---

*Pollee Inc — Real Democracy, one transaction at a time.*