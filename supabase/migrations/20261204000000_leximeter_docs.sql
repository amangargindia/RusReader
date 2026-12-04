-- LexiMeter cloud store (applied to the "RusReader" Supabase project, ref hwttvokywncjuohcwrcb).
-- One JSON document per key: 'data' (words, rules, daily state) and 'prompt'.
-- Only the leximeter-sync edge function (service role) touches it; RLS with no policies blocks anon/authenticated.
create table public.leximeter_docs (
  id text primary key,
  content jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.leximeter_docs enable row level security;
revoke all on public.leximeter_docs from anon, authenticated;

-- Atomic compare-and-set: writes only if the row is still at p_base (null = must not exist yet).
-- Returns the new updated_at, or null when another device wrote first.
create or replace function public.leximeter_put(p_id text, p_content jsonb, p_base timestamptz)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ts timestamptz := clock_timestamp();
  v_n int;
begin
  if p_base is null then
    insert into leximeter_docs (id, content, updated_at) values (p_id, p_content, v_ts)
    on conflict (id) do nothing;
  else
    update leximeter_docs set content = p_content, updated_at = v_ts
    where id = p_id and updated_at = p_base;
  end if;
  get diagnostics v_n = row_count;
  return case when v_n = 1 then v_ts else null end;
end;
$$;
revoke execute on function public.leximeter_put(text, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.leximeter_put(text, jsonb, timestamptz) to service_role;
