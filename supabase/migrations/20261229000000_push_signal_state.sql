-- Persist the last observed strategy signal so repeated API polls do not send duplicate pushes.
create table if not exists public.push_signal_state (
  id text primary key default 'global',
  signal text not null check (signal in ('BUY', 'SELL', 'WAIT')),
  updated_at timestamptz not null default now()
);

alter table public.push_signal_state enable row level security;
revoke all on public.push_signal_state from anon, authenticated;
grant all on public.push_signal_state to service_role;

create or replace function public.claim_push_signal_transition(p_signal text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  changed boolean := false;
begin
  if p_signal not in ('BUY', 'SELL', 'WAIT') then
    raise exception 'Invalid signal';
  end if;

  insert into public.push_signal_state (id, signal, updated_at)
  values ('global', p_signal, now())
  on conflict (id) do update
    set signal = excluded.signal,
        updated_at = now()
    where public.push_signal_state.signal is distinct from excluded.signal
  returning true into changed;

  return coalesce(changed, false);
end;
$$;

revoke all on function public.claim_push_signal_transition(text) from public, anon, authenticated;
grant execute on function public.claim_push_signal_transition(text) to service_role;
