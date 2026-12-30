create table if not exists public.mt5_automation_settings (
  access_code_id text primary key,
  auto_close boolean not null default false,
  auto_trading boolean not null default false,
  target_profit numeric not null default 0.10 check (target_profit > 0 and target_profit <= 1000000),
  lot_size numeric not null default 0.01 check (lot_size >= 0.01 and lot_size <= 100),
  close_mode text not null default 'per_position' check (close_mode in ('per_position','total')),
  updated_at timestamptz not null default now()
);

alter table public.mt5_automation_settings enable row level security;
revoke all on public.mt5_automation_settings from anon, authenticated;
grant all on public.mt5_automation_settings to service_role;

alter table public.mt5_automation_settings
  add column if not exists smart_target boolean not null default false,
  add column if not exists manual_target_rr numeric not null default 3
    check (manual_target_rr >= 0.5 and manual_target_rr <= 5);
