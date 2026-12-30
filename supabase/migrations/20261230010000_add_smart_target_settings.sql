alter table public.mt5_automation_settings
  add column if not exists smart_target boolean not null default false,
  add column if not exists manual_target_rr numeric not null default 3;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'mt5_automation_settings_manual_target_rr_check'
      and conrelid = 'public.mt5_automation_settings'::regclass
  ) then
    alter table public.mt5_automation_settings
      add constraint mt5_automation_settings_manual_target_rr_check
      check (manual_target_rr >= 0.5 and manual_target_rr <= 5);
  end if;
end $$;
