-- Reminder emails: when each reminder was sent (null = not sent yet). Written only by the
-- send-booking-reminders Edge Function (service role).
alter table public.reservations
  add column if not exists reminder_48h_sent_at timestamptz,
  add column if not exists course_deadline_reminder_sent_at timestamptz;

-- Cancel page needs the course to show the right cancellation policy / fee.
-- Return type changes, so drop and recreate (one transaction, same security as before).
drop function public.get_reservation_by_token(uuid);
create function public.get_reservation_by_token(p_token uuid)
returns table (id uuid, name text, email text, date date, arrival_time text, party_size smallint, status text,
               course_menu text, course_guest_count integer)
language sql
stable
security definer
set search_path = public
as $$
  select r.id, r.name, r.email, r.date, r.arrival_time, r.party_size, r.status,
         r.course_menu, r.course_guest_count
  from reservations r
  where r.cancellation_token = p_token;
$$;
revoke all on function public.get_reservation_by_token(uuid) from public;
grant execute on function public.get_reservation_by_token(uuid) to anon, authenticated;
