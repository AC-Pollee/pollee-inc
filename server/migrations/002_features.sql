-- Uploaded files. Kept in the database so one backup holds everything and any host will do.
create table files (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references users(id) on delete cascade,
  name         text not null,
  content_type text not null,
  size         int not null,
  is_public    boolean not null default false,
  bytes        bytea not null,
  created_at   timestamptz not null default now()
);
create index on files (owner_id);

-- Each text is translated once per language, then reused.
create table translations (
  key        text primary key,
  result     jsonb not null,
  created_at timestamptz not null default now()
);

create table google_accounts (
  subject text primary key,
  user_id uuid not null unique references users(id) on delete cascade
);

create unique index one_clap_per_member on records ((data->>'comment_id'), created_by) where entity = 'Clap';
create index messages_by_conversation on records ((data->>'conversation_id'), created_at) where entity = 'Message';
