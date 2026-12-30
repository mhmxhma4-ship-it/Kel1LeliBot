create table if not exists public.signal_history (
  id uuid primary key default gen_random_uuid(),
  access_code_id uuid not null references public.access_codes(id) on delete cascade,
  symbol text not null default 'XAUUSD',
  direction text not null check (direction in ('BUY', 'SELL')),
  entry_price numeric(18, 5) not null,
  take_profit numeric(18, 5) not null,
  stop_loss numeric(18, 5) not null,
  confidence numeric(7, 3),
  latest_candle_at timestamptz not null,
  signal_time timestamptz not null default now(),
  status text not null default 'PENDING' check (status in ('PENDING', 'CORRECT', 'INCORRECT')),
  resolved_at timestamptz,
  outcome_price numeric(18, 5),
  created_at timestamptz not null default now(),
  unique (access_code_id, latest_candle_at, direction)
);

create index if not exists signal_history_access_time_idx
  on public.signal_history (access_code_id, signal_time desc);

alter table public.signal_history enable row level security;
revoke all on public.signal_history from anon, authenticated;
grant select, insert, update, delete on public.signal_history to service_role;
