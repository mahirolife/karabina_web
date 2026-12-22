-- Lets the database make HTTP calls (used by the hourly reminder cron job).
create extension if not exists pg_net;
