-- Limited, public-callable functions so the public pages never read the reservations table directly.
-- SECURITY DEFINER is intentional: they bypass RLS but return only the fields listed below.
-- (The Supabase advisor warns about anon-executable SECURITY DEFINER functions; this is expected here.)

-- Minimal data the public booking page needs for its in-browser capacity check.
-- No names, contact details, notes or card IDs.
create function public.get_booking_snapshot(p_date date)
returns json
language sql
stable
security definer
set search_path = public
as $$
  select json_build_object(
    'reservations', coalesce((
      select json_agg(json_build_object(
        'id', r.id,
        'created_at', r.created_at,
        'party_size', r.party_size,
        'cycle', r.cycle,
        'status', r.status,
        'locked', r.locked,
        'course_menu', r.course_menu,
        'course_guest_count', r.course_guest_count
      ))
      from reservations r
      where r.date = p_date and r.status <> 'cancelled'
    ), '[]'::json),
    'occupied', coalesce((
      select json_agg(json_build_object(
        'reservation_id', a.reservation_id,
        'cycle', a.cycle,
        'table_name', a.table_name
      ))
      from table_assignments a
      join reservations r on r.id = a.reservation_id
      where a.date = p_date
        and r.status <> 'cancelled'
        and (r.status = 'seated' or r.locked = true)
    ), '[]'::json)
  );
$$;

-- Cancel page lookup: only the row matching the guest's secret token.
create function public.get_reservation_by_token(p_token uuid)
returns table (id uuid, name text, email text, date date, arrival_time text, party_size smallint, status text)
language sql
stable
security definer
set search_path = public
as $$
  select r.id, r.name, r.email, r.date, r.arrival_time, r.party_size, r.status
  from reservations r
  where r.cancellation_token = p_token;
$$;

-- Cancel by token: only that one row, only status/cancelled_at, and its table assignment is released.
create function public.cancel_reservation_by_token(p_token uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  update reservations
     set status = 'cancelled', cancelled_at = now()
   where cancellation_token = p_token
     and status <> 'cancelled'
  returning id into v_id;

  if v_id is null then
    return false;
  end if;

  delete from table_assignments where reservation_id = v_id;
  return true;
end;
$$;

revoke all on function public.get_booking_snapshot(date) from public;
revoke all on function public.get_reservation_by_token(uuid) from public;
revoke all on function public.cancel_reservation_by_token(uuid) from public;
grant execute on function public.get_booking_snapshot(date) to anon, authenticated;
grant execute on function public.get_reservation_by_token(uuid) to anon, authenticated;
grant execute on function public.cancel_reservation_by_token(uuid) to anon, authenticated;
