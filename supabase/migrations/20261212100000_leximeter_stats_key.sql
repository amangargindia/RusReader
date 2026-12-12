-- Read-only key for the stats CSVs (leximeter-sync ?stats=...&key=...), used by the Google Sheet's IMPORTDATA,
-- which cannot send headers. Made here, kept in Supabase Vault, read by the function through
-- leximeter_stats_key() (service role only). It opens only the stats tables, nothing else.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'leximeter_stats') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(24), 'hex'), 'leximeter_stats', 'Read-only key for the stats CSVs');
  end if;
end $$;

create or replace function public.leximeter_stats_key() returns text
language sql security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'leximeter_stats' limit 1
$$;
revoke all on function public.leximeter_stats_key() from public, anon, authenticated;
grant execute on function public.leximeter_stats_key() to service_role;
