-- The node protocol: which other nodes we know, which poll records we have mirrored from them,
-- and the signed attestations (ours and theirs) that say who verified what.

-- Other nodes we have heard of. Just a hint for where to look; trust comes from signatures.
create table peers (
  public_key text primary key,
  url        text not null,
  name       text not null default '',
  added_at   timestamptz not null default now(),
  last_seen  timestamptz
);

-- A sealed poll record copied from another node, kept so we can re-serve and re-check it.
-- origin is the public key that signed it. We only mirror records that verify.
create table mirrors (
  poll_id     uuid not null,
  origin      text not null,
  entries     jsonb not null,
  head        text not null,
  total       int not null,
  options     jsonb not null,
  closed      boolean not null,
  verified_at timestamptz not null default now(),
  primary key (poll_id, origin)
);

-- Signed attestations, ours and other nodes'. One per (poll, attesting node): the latest.
create table attestations (
  poll_id   uuid not null,
  by        text not null,     -- the node that verified and signed this
  origin    text not null,     -- the node that signed the ledger it checked
  head      text not null,
  total     int not null,
  options   jsonb not null,
  closed    boolean not null,
  at        timestamptz not null,
  body      jsonb not null,    -- the full signed attestation, so peers can re-verify it
  signature text not null,
  primary key (poll_id, by)
);
create index on attestations (poll_id);
