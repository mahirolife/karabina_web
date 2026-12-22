-- Shared secret between the hourly cron job and the send-booking-reminders Edge Function.
-- Generated inside the database (never typed or seen by anyone) and stored in Supabase Vault.
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'reminder_cron_secret',
                           'Auth header for send-booking-reminders (x-cron-secret)')
where not exists (select 1 from vault.secrets where name = 'reminder_cron_secret');

-- Lets the Edge Function (service role only) read the secret to check incoming calls.
create or replace function public.get_reminder_cron_secret()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'reminder_cron_secret';
$$;
revoke all on function public.get_reminder_cron_secret() from public, anon, authenticated;
grant execute on function public.get_reminder_cron_secret() to service_role;
