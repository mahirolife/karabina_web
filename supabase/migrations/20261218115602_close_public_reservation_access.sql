-- Removes the public (anon) access rules on reservations / table_assignments. No data is changed.
-- The public pages use get_booking_snapshot / get_reservation_by_token / cancel_reservation_by_token instead.
-- To undo, see supabase/rollback/20261218115602_close_public_reservation_access.down.sql
drop policy anon_select_reservations on public.reservations;
drop policy anon_cancel_reservation on public.reservations;
drop policy anon_delete_cancelled_assignments on public.table_assignments;

-- Public inserts may only create a fresh, unlocked, uncharged, pending booking.
drop policy anon_insert_reservations on public.reservations;
create policy anon_insert_reservations on public.reservations for insert to anon
  with check (
    status = 'pending'
    and locked = false
    and cancelled_at is null
    and charged_at is null
    and charge_amount_yen is null
    and staff_notes is null
  );
