import "jsr:@supabase/functions-js/edge-runtime.d.ts";
// @ts-ignore
import { createClient } from "npm:@supabase/supabase-js@2";
import { renderEmail, emailSubject } from "../_shared/reservationEmail.ts";

// Called by BookingPage right after a guest books online (no JWT; it only emails the
// reservation's own address, so a caller can't send it anywhere else).

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  try {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
    if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: corsHeaders });

    const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
    const RESEND_FROM = Deno.env.get("RESEND_FROM_ADDRESS") ?? "Karabina <reservations@karabina-niseko.com>";
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

    const { reservation_id, site_url } = await req.json();
    if (!reservation_id || !site_url) return json({ error: "Missing reservation_id or site_url" }, 400);

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const { data: r, error: dbError } = await supabase
      .from("reservations")
      .select("name, email, date, arrival_time, party_size, cancellation_token, course_menu, course_guest_count")
      .eq("id", reservation_id)
      .single();

    if (dbError || !r) {
      console.error("DB error:", dbError);
      return json({ error: "Reservation not found" }, 404);
    }
    if (!r.email) return json({ error: "Reservation has no email" }, 400);
    if (!RESEND_API_KEY) {
      console.error("RESEND_API_KEY secret is not set");
      return json({ error: "Email service not configured" }, 500);
    }

    const html = renderEmail("confirmation", r, `${site_url}/cancel/${r.cancellation_token}`);

    const resendRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: RESEND_FROM, to: [r.email], subject: emailSubject("confirmation"), html }),
    });
    const resendBody = await resendRes.text();
    console.log("Resend status:", resendRes.status, "course:", r.course_menu ?? "none");

    if (!resendRes.ok) return json({ error: "Failed to send email", detail: resendBody }, 500);
    return json({ success: true });
  } catch (err) {
    console.error("Unhandled error:", err);
    return json({ error: "Internal server error", detail: String(err) }, 500);
  }
});
