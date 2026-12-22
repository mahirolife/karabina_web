-- Emergency stop for reminder emails (not applied automatically).
select cron.unschedule('send-booking-reminders');
