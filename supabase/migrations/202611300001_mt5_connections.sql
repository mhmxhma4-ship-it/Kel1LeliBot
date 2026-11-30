create table if not exists public.mt5_connections (
  access_code_id text primary key,
  terminal_id text not null unique,
  mt5_login text not null,
  mt5_server text not null,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.mt5_connections enable row level security;

revoke all on table public.mt5_connections from anon, authenticated;
grant all on table public.mt5_connections to service_role;
