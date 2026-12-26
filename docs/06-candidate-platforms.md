# Pollee on many platforms — candidate hardware

**Status:** Draft v0.1 — 2026-12-26
**Authority:** *Democracy Now* §2.6, §3.7, §3.7.1, §3.14.5, §3.14.7; Annexure F.
**Companion to:** `05-distribution.md` (how nodes check each other), `02-architecture.md` (the device).

The aim is "a distributable code of governance": Pollee running as many nodes across many
kinds of hardware, so that no one company, host or country holds the democracy. This document
asks the practical question behind that aim — **what can actually run a Pollee node, and what
would it take?** — and looks squarely at the idea of recycling games consoles (Xbox,
PlayStation, Nintendo) for it.

The short answer: portability is a software property, and we already have it (`core/` is plain
JavaScript with no dependencies). The limit is not our code. It is that the most eye-catching
hardware — locked games consoles — is the worst fit on law, reliability and, most of all, on
the sovereignty argument Pollee is built on. The real recycling win is ordinary computers.

---

## 1. What a Pollee node needs

There is not one "node". There are three roles, light to heavy, and most hardware can do the
light ones.

| Role | What it does | Needs | Runs on |
|---|---|---|---|
| **Checking node** | Copies a closed poll's signed record and recounts it (`core/verify-poll.js`); can mirror records | Any modern JavaScript engine with Web Crypto Ed25519. ~tens of MB RAM | Almost anything: a phone, a browser tab, a Raspberry Pi, an old laptop |
| **Full node** | Sign-in, polls, voting, discussions — a constituency's own server (`server/`) | Node 22 + PostgreSQL. ~1 GB RAM, a few GB storage | Any Linux/Windows machine, SBC, mini-PC, VPS |
| **AI node** | Local assistance for Infomarians and members: summarise, draft, translate, flag, collate evidence (§3.7.1, §3.14.5) | A GPU or NPU and 8 GB+ memory to run a small open model at usable speed | An edge-AI board (Jetson-class), a mini-PC with an NPU, or a PC with a GPU |

Two things follow:

- The **checking node** is the heart of the distributed idea, and it is cheap. Anything that
  can run JavaScript can hold a copy of a poll's record and prove the count. This is where
  "infinitely distributable" is literally true.
- The **AI node** is the expensive, demanding role. It is what makes most consoles and small
  boards interesting (they have real compute) and also what makes the locked ones useless (you
  can't get at that compute).

---

## 2. What we already have

`core/ledger.js` and `core/budget.js` use only standard JavaScript and Web Crypto — no
database, no server, no packages. The same files already ran identically on Node, Bun and a
browser (see `05-distribution.md`). So the portable layer exists today. Adding a platform is
not a matter of porting the rules; it is a matter of whether that platform will let us run
*any* code of our own, and run it reliably.

That reframes the whole exercise: **the question is never "can Pollee run there?" It is "will
the hardware's owner let anyone run their own code there, and can we count on it?"**

---

## 3. Candidate platforms, rated

"Open" below means: can a member run our code on it without defeating a lock the manufacturer
put there to stop them?

| Platform | Open? | AI-capable | Reliable supply | Legal to repurpose | Fit |
|---|---|---|---|---|---|
| Old PC / laptop / thin client | Yes | If it has a GPU | Yes (everywhere) | Yes | **Best recycling fit** |
| Single-board computer (Raspberry Pi 5, etc.) | Yes | Weak without an add-on | Yes | Yes | **Best for cheap checking nodes** |
| Jetson-class edge board | Yes | **Yes** | Yes | Yes | **Best dedicated AI node** |
| Mini-PC with NPU | Yes | Yes | Yes | Yes | Good all-rounder |
| Decommissioned server | Yes | Sometimes | Lumpy | Yes | Good for a constituency hub |
| **Xbox Series S/X** | Partly (official Dev Mode) | Not really (sandbox) | Yes | Yes (Dev Mode) | Niche; see below |
| **PlayStation 5** | No (exploit only) | Can't reach it | No | No | Not recommended |
| **Nintendo Switch / Switch 2** | No (exploit only) | Can't reach it | No | No | Not recommended |

---

## 4. Games consoles — the honest assessment

Consoles are tempting: powerful, cheap second-hand, and throwing them away is a waste. But
turning them into Pollee nodes runs into three walls. The third is the one that matters most
for this project.

### 4.1 Each console, as of late 2026

- **Xbox Series S/X — the only console with a sanctioned path.** Microsoft sells an official
  **Developer Mode**: a one-off registration turns a retail console into a sandboxed dev
  machine that runs your own apps, no lock-breaking involved. The catch is what the sandbox
  allows. It runs only **UWP** apps (not an ordinary Linux/Node/Postgres stack), gives an app
  about **1 GB of memory and a fraction of the CPU/GPU**, caps file sizes, and keeps the dev
  side walled off from the retail side. You could, with real effort, build a cut-down
  **checking node** packaged as a UWP app. You could not run our full server or a serious
  local model there. It is legal and stable, but it is a science project, not a backbone.

- **PlayStation 5 — no sanctioned path.** There is no developer mode for the public. Running
  your own code means using an exploit chain, which is a cat-and-mouse with Sony's firmware:
  routes come and go, they are typically **non-persistent** (re-run at every boot), and they
  **block the console from the network** once used. You cannot build a dependable fleet on
  something that breaks at the next firmware update and has to be re-exploited after every
  power cycle.

- **Nintendo Switch / Switch 2 — no sanctioned path, actively fought.** The *original* Switch
  had an unpatchable boot-ROM flaw on early units, which is why its homebrew scene is large.
  The **Switch 2** is different: exploits have appeared and Nintendo has patched them quickly
  (a late-2026 software jailbreak was closed within weeks by a firmware update). There is no
  stable custom firmware for it, and Nintendo is the most litigious of the three vendors.

### 4.2 The three walls

1. **Legality.** Breaking a console's locks is not a grey area you can wave away. In the US,
   **DMCA §1201 makes circumventing the protection its own offence**, separate from any
   copyright infringement — so "we're not pirating anything, just running our own civic app"
   is not a defence to the circumvention itself. The Copyright Office has granted jailbreak
   exemptions for phones and tablets but **never for games consoles**, and the console repair
   exemption is narrow (optical-drive repair only). Australia has its own technological-
   protection-measure regime under the Copyright Act; this needs local legal advice before any
   console work, not a guess. Beyond the law, every one of these also breaks the
   manufacturer's terms of service and the warranty, and invites a hardware ban.

2. **Reliability and supply.** A democracy's infrastructure has to be dependable and
   reproducible. Exploit-based nodes are neither. They depend on the console staying on an old
   firmware, they can stop working overnight, and you cannot buy a steady stream of
   identically-exploitable consoles — the window moves with every patch. You would be building
   on sand.

3. **Sovereignty — the real objection.** This is the one that should settle it. *Democracy
   Now* §3.7.1 argues that the identity and vote infrastructure of a democracy is the one place
   a vendor lock-in stops being a commercial inconvenience and becomes a constitutional fact.
   A jailbroken PlayStation is **more** vendor-controlled, not less: Sony can disable it from
   afar, it depends on Sony's firmware schedule, and its security rests on an exploit Sony is
   trying to close. Putting a constituency's node on hardware whose maker is actively working
   to lock you out is the exact dependency the paper warns against. It would undercut the
   argument the platform is meant to embody.

**Conclusion on consoles:** treat them as an *experiment in e-waste reduction*, not as part of
the backbone. If anything, pursue only the **Xbox Dev Mode checking-node** build, because it is
the one lawful, stable path — and even then as a demonstration of reach, not as production
infrastructure. Do not build the vote or identity layer on any exploited console.

---

## 5. The recycling story that actually works

The instinct behind "recycle consoles" is right — reuse hardware, don't depend on new
purchases — but the better target is the enormous supply of **ordinary computers** that are
open by design:

- **Old PCs, laptops and thin clients.** A ten-year-old laptop runs Linux, Node and Postgres
  comfortably, and makes a fine full node for a constituency. These are discarded by the
  million, legal to repurpose, and need no tricks. One with a usable GPU can even run a small
  model.
- **Single-board computers** (Raspberry Pi 5 and kin, roughly US$80 up). Cheap, low-power,
  perfect for **checking nodes** that mirror and re-verify records. A handful spread across
  members is the most literal form of "distributable".
- **Decommissioned office servers.** Lumpy supply, but a gift when one appears: plenty for a
  constituency hub.

This is the honest version of the recycling aim: it diverts real e-waste, it is lawful, and it
is reproducible.

---

## 6. The dedicated Pollee box

For the role that needs real compute — **local AI** — a purpose-built board is the right
answer, and matches Annexure F. The **NVIDIA Jetson Orin Nano Super** is the reference point:
8 GB, up to 67 INT8 TOPS, 7–25 W, and it runs small open models locally (via Ollama and the
like). Its price moved during 2026 (launched at US$249, listed around US$399 later in the
year), so check NVIDIA's current figure before committing. Alternatives worth pricing: x86
mini-PCs with an NPU, or any mini-PC with a modest GPU.

A dedicated box also answers the sovereignty point that consoles fail: the member owns it
outright, no vendor can disable it, and — critically — it can keep the **key custody boundary**
of §3.7.1 (the box watches the ledger; the member's key lives on their separate Dedicated
Ledger Device, §2.6).

---

## 7. Local AI per role

The assistance Infomarians and members need — summarising discussions, drafting, translating,
flagging, collating and archiving evidence — is already wired into the app behind a
**swappable AI provider** (`server/src/ai.js`): it speaks either to Claude or to any
"chat-completions" server, which includes a model running on the constituency's own hardware.
So the software is ready; the hardware decides how good and how local it is:

- **No local AI:** the app simply hides those features (translation, the conflict scan). Fine
  for a checking node or a bare full node.
- **Modest local AI:** a mini-PC NPU or a Jetson-class board runs a small open model — enough
  for summaries, drafting and translation on-device, nothing leaving the constituency.
- **Shared AI:** several constituencies point at one AI node, trading some locality for cost.

---

## 8. Recommendation and roadmap

1. **Demonstrate now** on the hosted server (Sydney), on test data. This proves the model end
   to end and costs little.
2. **Prove "distributable" cheaply:** stand up two or three **checking nodes** on an old
   laptop and a Raspberry Pi, and show them independently recounting a closed poll from its
   signed record. This is the distributed claim made real, lawfully, this quarter.
3. **Build one dedicated AI box** (Jetson-class) as the reference node, with a local model
   doing Infomarian assistance. This is the §3.7.1 story in hardware.
4. **If a console demo is wanted,** scope only the **Xbox Dev Mode checking-node** — the single
   lawful, stable path — and treat it as outreach, not infrastructure.
5. **Leave PS5 and Switch alone** for production. Revisit only if a vendor ever ships an
   official open/dev mode.

## 9. What this means for the code

- Keep `core/` dependency-free and small, so the checking node runs anywhere. (Done.)
- Define the **node protocol** — how nodes discover each other, mirror records and attest —
  as the next build after features (`05-distribution.md` §"Limits today").
- Package targets, in order of value: a one-command **full-node image** (Docker, done) for
  PCs/SBCs/mini-PCs; a tiny **checking-node bundle** for the smallest hardware; and, only if
  pursued, a **UWP checking-node** for Xbox Dev Mode.
- Keep the AI provider swappable (done), so a constituency can choose Claude, a shared node, or
  its own board without any code change.

The platform is already as portable as its lightest node. The work ahead is the node protocol
and the hardware we can stand behind — not breaking into hardware we can't.
