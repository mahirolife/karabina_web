import { supabase } from './supabase';
import type { Reservation, TableAssignment } from './types';

// Public booking page data, fetched via the `get_booking_snapshot` RPC.
// It returns only what the capacity check needs: no names, contact details, notes or card IDs.
// Rows are padded into the full Reservation / TableAssignment shapes so assignCycle can use them unchanged.

interface SnapshotReservation {
  id: string;
  created_at: string | null;
  party_size: number;
  cycle: 1 | 2;
  status: Reservation['status'];
  locked: boolean;
  course_menu: 'casual' | 'premium' | null;
  course_guest_count: number | null;
}

interface SnapshotOccupied {
  reservation_id: string;
  cycle: 1 | 2;
  table_name: string;
}

export async function fetchBookingSnapshot(date: string): Promise<{
  reservations: Reservation[];
  assignments: TableAssignment[];
}> {
  const { data, error } = await supabase.rpc('get_booking_snapshot', { p_date: date });
  if (error) throw error;

  const raw = (data ?? {}) as { reservations?: SnapshotReservation[]; occupied?: SnapshotOccupied[] };

  const reservations: Reservation[] = (raw.reservations ?? []).map(r => ({
    ...r,
    name: '',
    email: '',
    phone: '',
    date,
    arrival_time: '',
    notes: null,
    shared_table: false,
    shared_table_consent: false,
    square_card_token: null,
  }));

  const assignments: TableAssignment[] = (raw.occupied ?? []).map((a, i) => ({
    id: `snapshot-${i}`,
    created_at: null,
    reservation_id: a.reservation_id,
    table_name: a.table_name,
    physical_table_name: a.table_name,
    date,
    cycle: a.cycle,
    assignment_mode: 'comfort',
    was_reassigned: false,
    requires_staff_review: false,
  }));

  return { reservations, assignments };
}
