alter table public.mt5_automation_settings
  add column if not exists manual_trade_target_usd numeric not null default 0.05;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'mt5_automation_settings_manual_trade_target_usd_check'
      and conrelid = 'public.mt5_automation_settings'::regclass
  ) then
    alter table public.mt5_automation_settings
      add constraint mt5_automation_settings_manual_trade_target_usd_check
      check (manual_trade_target_usd > 0 and manual_trade_target_usd <= 1000000);
  end if;
end $$;
