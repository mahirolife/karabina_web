import { addDays, format } from 'date-fns';
import type { Reservation, Table } from './types';

export const COURSE_CAP = 10;

export type WeekReservation = Pick<
  Reservation,
  'id' | 'date' | 'cycle' | 'party_size' | 'name' | 'notes' | 'course_menu' | 'course_guest_count'
>;

export interface DayNote {
  id: string;
  name: string;
  partySize: number;
  cycle: 1 | 2;
  text: string;
}

export interface CourseCounts {
  casual: number;
  premium: number;
}

export interface DaySummary {
  date: string; // "YYYY-MM-DD"
  isClosed: boolean;
  covers: number;
  cycleCovers: Record<1 | 2, number>;
  courses: Record<1 | 2, CourseCounts>;
  notes: DayNote[];
}

export interface WeekSummary {
  days: DaySummary[];
  covers: number;
  casual: number;
  premium: number;
  notes: number;
}

/**
 * Comfortable seats in one seating. Combination and split rows are skipped
 * because they describe the same physical seats as the base tables.
 */
export function comfortSeatsPerCycle(tables: Table[]): number {
  return tables
    .filter(t => !t.is_combination && !t.is_split)
    .reduce((sum, t) => sum + (t.comfort_max ?? t.absolute_max), 0);
}

export function summariseWeek(
  reservations: WeekReservation[],
  closedDates: string[],
  startDate: Date,
): WeekSummary {
  const days: DaySummary[] = Array.from({ length: 7 }, (_, i) => {
    const date = format(addDays(startDate, i), 'yyyy-MM-dd');
    return {
      date,
      isClosed: closedDates.includes(date),
      covers: 0,
      cycleCovers: { 1: 0, 2: 0 },
      courses: { 1: { casual: 0, premium: 0 }, 2: { casual: 0, premium: 0 } },
      notes: [],
    };
  });
  const byDate = new Map(days.map(d => [d.date, d]));

  const week: WeekSummary = { days, covers: 0, casual: 0, premium: 0, notes: 0 };

  for (const r of reservations) {
    const day = byDate.get(r.date);
    if (!day) continue;

    day.covers += r.party_size;
    day.cycleCovers[r.cycle] += r.party_size;
    week.covers += r.party_size;

    if (r.course_menu) {
      const guests = r.course_guest_count ?? r.party_size;
      day.courses[r.cycle][r.course_menu] += guests;
      week[r.course_menu] += guests;
    }

    const text = r.notes?.trim();
    if (text) {
      day.notes.push({ id: r.id, name: r.name, partySize: r.party_size, cycle: r.cycle, text });
      week.notes += 1;
    }
  }

  for (const day of days) {
    day.notes.sort((a, b) => a.cycle - b.cycle);
  }

  return week;
}
