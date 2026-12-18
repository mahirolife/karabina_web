-- EMERGENCY UNDO for migration 20261218115602_close_public_reservation_access.
-- Restores the pre-2026-12-18 public policies. WARNING: this re-exposes all guest data
-- to anyone with the public anon key and lets anyone cancel any booking. Use only to
-- unblock the live booking flow, then fix forward.
-- This file is intentionally outside supabase/migrations so it is never applied automatically.
create policy anon_select_reservations on public.reservations for select to anon using (true);
create policy anon_cancel_reservation on public.reservations for update to anon
  using (status <> 'cancelled') with check (status = 'cancelled');
create policy anon_delete_cancelled_assignments on public.table_assignments for delete to anon
  using (exists (select 1 from public.reservations r where r.id = table_assignments.reservation_id and r.status = 'cancelled'));
drop policy anon_insert_reservations on public.reservations;
create policy anon_insert_reservations on public.reservations for insert to anon with check (true);
