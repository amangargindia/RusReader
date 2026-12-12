-- Our own clock for the story job: GitHub runs the workflow's 15-minute schedule only every 6-14 hours.
-- Every 20 minutes pg_cron calls the leximeter-sync function's "tick", which starts the GitHub story job when
-- fewer stories are ready than "Stories kept ready" (or the daily Kindle story is due) and none is running.
-- The tick's password is made here, kept in Supabase Vault, and read by the function through
-- leximeter_cron_secret() (service role only), so it never appears in the repo or anywhere else.
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'leximeter_cron') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(24), 'hex'), 'leximeter_cron', 'Password for the leximeter-sync tick');
  end if;
end $$;

create or replace function public.leximeter_cron_secret() returns text
language sql security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'leximeter_cron' limit 1
$$;
revoke all on function public.leximeter_cron_secret() from public, anon, authenticated;
grant execute on function public.leximeter_cron_secret() to service_role;

select cron.unschedule('leximeter-tick') where exists (select 1 from cron.job where jobname = 'leximeter-tick');
select cron.schedule('leximeter-tick', '*/20 * * * *', $$
  select net.http_post(
    url := 'https://hwttvokywncjuohcwrcb.supabase.co/functions/v1/leximeter-sync',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'leximeter_cron' limit 1)),
    body := '{"doc":"tick"}'::jsonb,
    timeout_milliseconds := 20000
  )
$$);
