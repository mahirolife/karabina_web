-- スタッフノート: staff-only note per reservation, separate from the guest's own `notes` (特記事項).
alter table public.reservations add column if not exists staff_notes text;
