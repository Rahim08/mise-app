-- Read-only API keys for external clients (GET /api/v1/*).
-- Only the SHA-256 hash of a key is stored; the plain key is shown once at creation.
create table if not exists api_keys (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references restaurants(id) on delete cascade,
  name text not null,
  key_hash text not null unique,
  key_prefix text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists api_keys_restaurant_idx on api_keys(restaurant_id);
alter table api_keys enable row level security;
-- No policies: only the service-role key (server) can touch this table.
