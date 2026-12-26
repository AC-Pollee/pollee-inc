-- Pollee database, stage 1: members, sign-in, polls and secret ballots.
-- Plain PostgreSQL 14+. No extensions, so it runs on any host.

create table users (
  id                uuid primary key default gen_random_uuid(),
  email             text not null unique check (email = lower(email)),
  password_hash     text,
  email_verified_at timestamptz,
  -- Privileged fields. Members can never write these themselves.
  user_role         text not null default 'voter'
                    check (user_role in ('voter','infomarian','admin','franchise_manager','master_franchiser')),
  voter_id          text unique,
  confirmed_at      timestamptz,
  standing          jsonb not null default '{}',  -- reputation, strikes, restrictions
  change_history    jsonb not null default '[]',
  -- Fields the member manages (name, date of birth, constituency, language...).
  profile           jsonb not null default '{}',
  last_active_at    timestamptz,
  created_at        timestamptz not null default now()
);

create table sessions (
  token_hash text primary key,
  user_id    uuid not null references users(id) on delete cascade,
  expires_at timestamptz not null
);
create index on sessions (user_id);

-- One live code per member and purpose: sign-up, membership confirmation, reset.
create table email_codes (
  user_id       uuid not null references users(id) on delete cascade,
  purpose       text not null check (purpose in ('signup','confirm','reset')),
  code_hash     text not null,
  password_hash text,             -- password chosen at sign-up, applied on success
  attempts      int not null default 0,
  expires_at    timestamptz not null,
  primary key (user_id, purpose)
);

-- Polls, constituencies, comments, delegations and the other content types.
create table records (
  id         uuid primary key default gen_random_uuid(),
  entity     text not null,
  created_by uuid references users(id) on delete set null,
  data       jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on records (entity, created_at desc);
create index on records using gin (data jsonb_path_ops);

-- Ballots carry no name, email, member ID or voter ID. voter_key is a keyed
-- hash of member + poll; it differs from poll to poll, and cannot be worked out
-- from this database alone (the key lives in the server's settings).
create table ballots (
  seq            bigint generated always as identity primary key,
  poll_id        uuid not null references records(id) on delete restrict,
  voter_key      text not null,
  cast_by_key    text not null,           -- differs from voter_key when a delegate cast it
  cast_id        uuid not null,           -- groups what was cast in one submission
  option_id      text not null,
  account_binding text not null check (account_binding in ('yes','no','rts')),
  via_delegation boolean not null default false,
  is_change      boolean not null default false,
  infomarian_id  text,
  cast_at        timestamptz not null,    -- to the hour only
  superseded     boolean not null default false
);
-- The database itself refuses a second counted ballot for the same person.
create unique index one_counted_ballot_per_person on ballots (poll_id, voter_key) where not superseded;
create index on ballots (poll_id, cast_by_key);

-- Ballots can be superseded, never edited or deleted.
create function ballots_append_only() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.superseded and not old.superseded
     and (to_jsonb(new) - 'superseded') = (to_jsonb(old) - 'superseded') then
    return new;
  end if;
  raise exception 'ballots are append-only';
end $$;
create trigger ballots_append_only before update or delete on ballots
  for each row execute function ballots_append_only();

-- The signed record of each poll (format: core/ledger.js). The ballots table above
-- is an index built from it, so any node can rebuild the count from this alone.
create table ledger (
  poll_id   uuid not null references records(id) on delete restrict,
  n         int not null,
  body      jsonb not null,
  hash      text not null,
  signature text not null,
  primary key (poll_id, n)
);
create function ledger_append_only() returns trigger language plpgsql as $$
begin raise exception 'the ledger is append-only'; end $$;
create trigger ledger_append_only before update or delete on ledger
  for each row execute function ledger_append_only();
