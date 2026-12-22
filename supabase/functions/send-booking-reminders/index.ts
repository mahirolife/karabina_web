import "jsr:@supabase/functions-js/edge-runtime.d.ts";
// @ts-ignore
import { createClient } from "npm:@supabase/supabase-js@2";
import { renderEmail, emailSubject, startAt, COURSE_FREE_CANCEL_HOURS, type EmailKind } from "../_shared/reservationEmail.ts";

// Sends reminder emails. Called hourly by pg_cron (see supabase/migrations/*_schedule_booking_reminders.sql).
// Requires header `x-cron-secret` matching the Vault secret `reminder_cron_secret`
// (read via the service-role-only RPC get_reminder_cron_secret; the cron job reads the same secret).
//
//   reminder48      — every online booking, once the start is ≤48h away (and >3h away),
//                     if it was booked more than 48h before the start.
//   courseDeadline  — course bookings only, once the start is ≤96h away and before the free-cancel
//                     deadline (start − 72h), if it was booked more than 96h before the start.
//
// Query params:
//   ?dry_run=1                       → list what would be sent; sends nothing, marks nothing.
//   ?preview_id=<uuid>&kind=<kind>   → send that email for one reservation to its own address,
//                                      ignoring the time windows and without marking it (for testing).

const HOUR = 3600_000;
const SITE_URL = "https://www.karabina-niseko.com";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), { status, headers: { "Content-Type": "application/json" } });

interface Row {
  id: string;
  created_at: string;
  name: string;
  email: string;
  date: string;
  arrival_time: string;
  party_size: number;
  status: string;
  course_menu: "casual" | "premium" | null;
  course_guest_count: number | null;
  cancellation_token: string;
  reminder_48h_sent_at: string | null;
  course_deadline_reminder_sent_at: string | null;
}

const COLUMNS = "id, created_at, name, email, date, arrival_time, party_size, status, course_menu, course_guest_count, cancellation_token, reminder_48h_sent_at, course_deadline_reminder_sent_at";
const SENT_COLUMN: Record<Exclude<EmailKind, "confirmation">, keyof Row> = {
  reminder48: "reminder_48h_sent_at",
  courseDeadline: "course_deadline_reminder_sent_at",
};

// created_at is `timestamp without time zone` holding UTC.
const createdAt = (r: Row) => new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(r.created_at) ? r.created_at : `${r.created_at}Z`);

function dueKinds(r: Row, now: number): Array<"reminder48" | "courseDeadline"> {
  const start = startAt(r.date, r.arrival_time).getTime();
  const booked = createdAt(r).getTime();
  const kinds: Array<"reminder48" | "courseDeadline"> = [];
  if (!r.reminder_48h_sent_at && start - now <= 48 * HOUR && start - now > 3 * HOUR && booked < start - 48 * HOUR) {
    kinds.push("reminder48");
  }
  if (r.course_menu && !r.course_deadline_reminder_sent_at && start - now <= 96 * HOUR
      && now < start - COURSE_FREE_CANCEL_HOURS * HOUR && booked < start - 96 * HOUR) {
    kinds.push("courseDeadline");
  }
  return kinds;
}

async function sendEmail(kind: EmailKind, r: Row): Promise<{ ok: boolean; detail?: string }> {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return { ok: false, detail: "RESEND_API_KEY not set" };
  const from = Deno.env.get("RESEND_FROM_ADDRESS") ?? "Karabina <reservations@karabina-niseko.com>";
  const html = renderEmail(kind, r, `${SITE_URL}/cancel/${r.cancellation_token}`);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [r.email], subject: emailSubject(kind), html }),
  });
  return res.ok ? { ok: true } : { ok: false, detail: `${res.status} ${await res.text()}` };
}

Deno.serve(async (req: Request) => {
  try {
    const supabase = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
    const provided = req.headers.get("x-cron-secret");
    if (!provided) return json({ error: "Unauthorized" }, 401);
    const { data: secret, error: secretError } = await supabase.rpc("get_reminder_cron_secret");
    if (secretError || !secret || provided !== secret) return json({ error: "Unauthorized" }, 401);

    const url = new URL(req.url);

    // ── Single-email test send ────────────────────────────────────────────────
    const previewId = url.searchParams.get("preview_id");
    if (previewId) {
      const kind = url.searchParams.get("kind") as EmailKind | null;
      if (!kind || !["confirmation", "reminder48", "courseDeadline"].includes(kind)) return json({ error: "bad kind" }, 400);
      const { data: r, error } = await supabase.from("reservations").select(COLUMNS).eq("id", previewId).single();
      if (error || !r || !r.email) return json({ error: "reservation not found or has no email" }, 404);
      const result = await sendEmail(kind, r as Row);
      return json({ preview: true, kind, to: r.email, ...result });
    }

    // ── Normal run ────────────────────────────────────────────────────────────
    const now = Date.now();
    const dryRun = url.searchParams.get("dry_run") === "1";
    // JST dates covering the next ~5 days; exact windows are checked per row.
    const jstToday = new Date(now + 9 * HOUR).toISOString().slice(0, 10);
    const jstLast = new Date(now + 9 * HOUR + 5 * 24 * HOUR).toISOString().slice(0, 10);

    const { data, error } = await supabase
      .from("reservations")
      .select(COLUMNS)
      .in("status", ["pending", "confirmed"])
      .neq("email", "")
      .not("email", "is", null)
      .gte("date", jstToday)
      .lte("date", jstLast);
    if (error) throw error;

    const due = (data as Row[]).flatMap(r => dueKinds(r, now).map(kind => ({ r, kind })));

    if (dryRun) {
      return json({
        dry_run: true,
        count: due.length,
        due: due.map(({ r, kind }) => ({ kind, id: r.id, date: r.date, time: r.arrival_time, course: r.course_menu })),
      });
    }

    const summary = { sent48: 0, sentCourse: 0, skipped: 0, failed: [] as Array<{ id: string; kind: string; detail?: string }> };
    for (const { r, kind } of due) {
      const col = SENT_COLUMN[kind];
      // Claim the row first, so two overlapping runs can never send the same email twice.
      const { data: claimed } = await supabase
        .from("reservations")
        .update({ [col]: new Date().toISOString() })
        .eq("id", r.id)
        .is(col, null)
        .select("id");
      if (!claimed || claimed.length === 0) { summary.skipped++; continue; }

      const result = await sendEmail(kind, r);
      await new Promise(res => setTimeout(res, 600)); // stay under Resend's ~2 emails/second limit
      if (result.ok) {
        if (kind === "reminder48") summary.sent48++; else summary.sentCourse++;
      } else {
        // Release the claim so the next hourly run retries.
        await supabase.from("reservations").update({ [col]: null }).eq("id", r.id);
        summary.failed.push({ id: r.id, kind, detail: result.detail });
      }
    }
    console.log("reminders:", JSON.stringify(summary));
    return json(summary);
  } catch (err) {
    console.error("Unhandled error:", err);
    return json({ error: "Internal server error", detail: String(err) }, 500);
  }
});
