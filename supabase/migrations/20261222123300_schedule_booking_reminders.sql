-- Hourly reminder emails: calls the send-booking-reminders Edge Function with the Vault secret.
create extension if not exists pg_cron;

select cron.schedule(
  'send-booking-reminders',
  '0 * * * *',
  $job$
  select net.http_post(
    url := 'https://ejoozfgalziknypbotnn.supabase.co/functions/v1/send-booking-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'reminder_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $job$
);
