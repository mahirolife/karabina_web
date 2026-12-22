# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev       # Start dev server (Express + Vite) at http://localhost:3000
npm run build     # Production Vite build → dist/
npm run lint      # TypeScript type check (npx tsc --noEmit)
npm run preview   # Serve the production build locally
```

There is no test framework. `npm run lint` (tsc --noEmit) is the only automated correctness check.

## Deployment

Hosted on **Vercel** at `https://www.karabina-niseko.com`. Vercel auto-deploys from the `main` branch on GitHub — pushing to `main` triggers a rebuild and deploy automatically. No manual `npm run build` or server restart needed.

## Architecture

**Stack:** React 19 + React Router 7 + Tailwind CSS v4, served via an Express server (`server.ts`) that wraps Vite middleware in dev and serves `dist/` in production. Backend is Supabase (Postgres + Edge Functions).

**Routes** (`src/App.tsx`):
- `/` — LandingPage
- `/menu` — FullMenuPage
- `/booking` — BookingPage (customer reservations)
- `/staff` — StaffDashboard (password-protected ops view)
- `/cancel/:token` — CancelPage

**Environment variables required:**
- `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`
- `VITE_SQUARE_APPLICATION_ID`, `VITE_SQUARE_LOCATION_ID`
- `SQUARE_ACCESS_TOKEN`, `SQUARE_ENVIRONMENT` (server-side only, used by `api/square/*`)
- `OPENWEATHER_API_KEY` (used by `/api/weather` proxy in `server.ts`)

On Vercel the Square variables are set for **Production only**, so card flows don't work on preview deployments. The Supabase variables are set for Production and Preview.

`DEV_MODE` is a hard-coded constant at the top of `src/pages/BookingPage.tsx` (normally `false`). Setting it to `true` locally skips Square card tokenization for test bookings. **Never commit it as `true`.** Local dev talks to the **production** Supabase database, so test bookings are real rows.

---

## Security Model (read before touching data access)

**Public pages (anon key) cannot read `reservations` or `table_assignments`.** A direct `supabase.from('reservations').select(...)` on a public page silently returns `[]`. Public pages use these `SECURITY DEFINER` RPCs instead (see `supabase/migrations/20261218111120_public_booking_rpcs.sql`):

| RPC | Used by | Returns |
|---|---|---|
| `get_booking_snapshot(p_date)` | BookingPage via `src/lib/bookingSnapshot.ts` | Non-cancelled reservations (id, created_at, party_size, cycle, status, locked, course fields only) + tables held by seated/locked parties |
| `get_reservation_by_token(p_token)` | CancelPage | The single booking matching the cancel token |
| `cancel_reservation_by_token(p_token)` | CancelPage | Cancels that booking and deletes its `table_assignments` |

- **Anon insert** into `reservations` is allowed only for `status='pending'`, `locked=false`, and null `cancelled_at`/`charged_at`/`charge_amount_yen`/`staff_notes`. BookingPage generates the row `id` client-side (`crypto.randomUUID()`) because it can't read the row back after inserting.
- **Staff** (any Supabase Auth user) have full access via the `staff_all_*` policies. Public sign-up is disabled in Supabase Auth; keep it that way, or anyone could get staff access.
- **`/api/square/charge`** requires `Authorization: Bearer <staff session access_token>`, checked by `api/_staffAuth.ts` (fails closed, ¥100,000 cap). `/api/square/save-card` is public because booking needs it.
- The email Edge Functions use the service-role key, so RLS doesn't affect them (see Emails below).
- Never expose names, contact details, notes, card IDs or cancel tokens through a new anon-accessible path.

**Database changes:** the migration history lives in Supabase (`list_migrations`). Migrations from 2026-12-18 onwards are also kept in `supabase/migrations/`. Older ones were applied directly and only exist in Supabase. Emergency undo SQL lives in `supabase/rollback/`, which is never applied automatically.

---

## Emails & Course Cancellation Policy

Edge Function sources live in `supabase/functions/` (deploy with the Supabase MCP `deploy_edge_function`, including `../_shared/reservationEmail.ts`; there is no CLI deploy setup). Both functions send via Resend (`RESEND_API_KEY`, from reservations@karabina-niseko.com).

- **`_shared/reservationEmail.ts`**: one bilingual template for every email, plus `startAt()`, `courseInfo()` and `COURSE_FREE_CANCEL_HOURS`. It's pure TS, and **the frontend imports it too** (BookingPage, CancelPage), so the policy numbers live in one place. `tsconfig.json` excludes `supabase/functions` from `npm run lint`.
- **`send-booking-confirmation`**: called by BookingPage after an online booking. Course bookings get a course box with price × guests = total and the free-cancel deadline.
- **`send-booking-reminders`**: run **hourly by pg_cron** (job `send-booking-reminders`). It needs the `x-cron-secret` header, which must equal the Vault secret `reminder_cron_secret` (checked via the service-role-only RPC `get_reminder_cron_secret`).
  - 48h reminder: every online booking (pending/confirmed, with an email) booked more than 48h ahead. Sent once the seating is ≤48h away (stops 3h before). Marked in `reservations.reminder_48h_sent_at`.
  - Course early reminder: course bookings booked more than 96h ahead. Sent once the seating is ≤96h away, before the deadline. Marked in `course_deadline_reminder_sent_at`.
  - Each row is claimed (sent_at set) before sending and released if Resend fails, so emails are never sent twice.
  - `?dry_run=1` lists what's due. `?preview_id=<uuid>&kind=confirmation|reminder48|courseDeadline` emails one booking's own address without marking it. Call it from SQL with `net.http_post` and the secret from `vault.decrypted_secrets`.
  - Emergency stop: `supabase/rollback/20261222123300_schedule_booking_reminders.down.sql`.
- **Policy:** a course can be cancelled free until **72h before the seating time**. After that, or for a no-show, the charge is **100% of course price × course guests** (casual ¥8,000, premium ¥12,000). Non-course bookings pay ¥3,000/person for a no-show or a cancellation within 24h. Courses can only be booked more than 72h ahead.

---

## Two-Phase Booking System

This is the core domain logic. Understanding both phases is essential before touching anything in `src/lib/` or the booking/staff pages.

### Phase 1 — Booking (BookingPage.tsx)
Pure in-memory capacity check. No `table_assignments` row is ever written at booking time.

0. Fetch the day's data with `fetchBookingSnapshot(date)` (`src/lib/bookingSnapshot.ts` → `get_booking_snapshot` RPC). It pads rows into `Reservation`/`TableAssignment` shapes; seated/locked parties' tables become `preOccupied`.
1. Call `assignCycle([...existingCycleReservations, newReservation], graph)` (in-memory, ~1ms).
2. If `newReservation.id` appears in `result.unassigned` → reject with a reason string.
3. If accepted → insert one `reservations` row only.

The slot-availability UI uses the same `assignCycle` check for each time slot to determine availability. There is no shared-table consent modal — 1A/1B are assigned silently when appropriate.

### Phase 2 — Seating Optimisation (StaffDashboard.tsx → `runPhase2Optimization`)
Runs automatically every time the `/staff` page loads or refreshes.

1. For each date+cycle, split reservations into **locked** (status=`'seated'` OR `locked=true`) and **unlocked** (`pending`/`confirmed`, not locked).
2. Build `preOccupied` from the seated parties' existing `table_assignments`.
3. Run `assignCycle(unlockedReservations, graph, preOccupied)`.
4. Delete old `table_assignments` for unlocked IDs, insert the new optimal set.

`table_assignments` is therefore always recomputed — never treated as ground truth except for seated guests.

---

## Table Graph (`src/lib/tableGraph.ts`)

**Physical vs logical names** — `physicalTables(name)` maps a logical table name to the atomic slots it occupies:
- `'1A'` → `['1A']`, `'1B'` → `['1B']` (independent halves of table 1)
- `'1'` → `['1A','1B']` (full table = both halves)
- `'1+2'` → `['1A','1B','2']`
- `'6+7'` → `['6','7']`, `'3+4'` → `['3','4']`
- Everything else is identity.

**`findSeatingOptions(graph, partySize, occupied)`** returns all viable tables/combos sorted:
1. By mode: `comfort` < `stretch` < `improvised`
2. Individual tables before combinations within the same mode (avoids wasting a combo when a single table suffices)
3. By `getComfortCapacity` ascending within same type+mode (tightest fit first)

**`assignmentMode`** for a given entity + partySize:
- `comfort` — partySize ≤ `comfort_max ?? absolute_max`
- `stretch` — partySize ≤ `absolute_max`
- `improvised` — exceeds `absolute_max` (tables only; combinations return `null`)

---

## Assignment Algorithm (`src/lib/assignTables.ts`)

`assignCycle(reservations, graph, preOccupied)`:
- Sorts parties **largest-first, FCFS tiebreaker** (hardest to seat goes first).
- `placeReservation` for each party:
  - **Phase 1**: grab the tightest free table via `findSeatingOptions`. If all remaining parties can also be seated (`scoreFreeSeatable < UNSEATED_PENALTY`), use it.
  - **Phase 2**: if Phase 1 leaves some parties unseated, try displacement via `PREFERENCE_ORDER` and pick whichever scores lower.
  - If no free table: attempt displacement using `PREFERENCE_ORDER`.
- `tryAssignToTable` recursively displaces blockers (max depth 5), preferring lateral/upgrade moves before one-step downgrades.
- `scoreFreeSeatable`: quality score = Σ(`comfort_max − party_size`) + 1000 per unseated party. Lower = better.
- `PREFERENCE_ORDER`: static per-party-size table preference list — used only for displacement chains, not initial free-table selection.
- **Swap pass** (runs after the greedy loop, before building results): iterates all assignment pairs; if a larger party is on a smaller-capacity table than a smaller party, swaps them when `canUse` passes and neither mode worsens. Repeats (`break outerLoop` + restart) until stable. This corrects tightest-fit greedy mispairings without affecting which tables are occupied.

**Split-table rule** (`canUse`): tables `1A` and `1B` require `res.party_size ≤ 4` only. No consent flags are checked.

---

## Supabase Schema (key tables)

| Table | Purpose |
|---|---|
| `reservations` | One row per booking; `status` ∈ `pending/confirmed/seated/cancelled`; `locked boolean` pins a reservation so Phase 2 never moves it; `notes` = guest's own 特記事項 (from the booking form); `staff_notes` = スタッフノート, edited only by staff in the reservation details modal |
| `table_assignments` | Written by Phase 2 only; `assignment_mode` ∈ `comfort/stretch/improvised` |
| `tables` | Physical + logical table config; `comfort_max` and `absolute_max` drive algorithm |
| `table_combinations` | Multi-table combos (6+7, 3+4, 1+2, 1+2+3…) |
| `restaurant_settings` | `party_of_one_enabled` flag |

**Cycles:** Cycle 1 = 18:00 seating, Cycle 2 = 20:00/20:30/21:00 seating. Treated as independent rooms for assignment purposes.
