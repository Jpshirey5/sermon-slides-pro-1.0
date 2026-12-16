// FREE TRIAL — step 1 of the export gate. The visitor gives an email; we send a one-time
// verification link. The link carries an opaque token, never the email.
//
// Rejected up front (before any email is sent): invalid or disposable addresses, addresses
// that already used their free export, and addresses that already have an account.

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.2";
import { getTrustedAppOrigin } from "../_shared/app-url.ts";
import { newTrialToken, sha256Hex } from "../trial-parse/helpers.ts";
import { isDisposableEmail, normalizeEmail } from "./emailHelpers.ts";

const ALLOWED_ORIGINS = [
  "https://sermonslidepro.com",
  "https://www.sermonslidepro.com",
  "http://localhost:8080",
  "http://localhost:5173",
];
const MAX_EMAILS_PER_SESSION = 3;
const RESEND_COOLDOWN_MS = 60_000;

const escapeHtml = (v: string) =>
  v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

serve(async (req) => {
  const origin = req.headers.get("origin") ?? "";
  const corsHeaders = {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : "https://sermonslidepro.com",
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  const fail = (error_code: string, error_message: string, status = 400) =>
    json({ success: false, error_code, error_message }, status);

  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return fail("INTERNAL", "Method not allowed", 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const resendApiKey = Deno.env.get("RESEND_API_KEY") ?? "";
  const resendFromEmail = Deno.env.get("RESEND_FROM_EMAIL") ?? "";
  const resendFromName = Deno.env.get("RESEND_FROM_NAME") || "Sermon Slide Pro";
  if (!supabaseUrl || !serviceRoleKey || !resendApiKey || !resendFromEmail) {
    return fail("INTERNAL", "Email isn't available right now.", 500);
  }
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

  try {
    const body = await req.json().catch(() => ({}));
    const trialToken = typeof body?.trial_token === "string" ? body.trial_token : "";
    const email = normalizeEmail(typeof body?.email === "string" ? body.email : "");
    const displayEmail = String(body?.email ?? "").trim().slice(0, 254);
    const consent = body?.marketing_consent === true;

    if (!trialToken) return fail("INVALID_TRIAL", "Your trial session has expired. Please upload your sermon again.");
    if (!email) return fail("INVALID_EMAIL", "Please enter a valid email address.");
    if (isDisposableEmail(email)) {
      return fail("DISPOSABLE_EMAIL", "Please use a permanent email address, not a temporary one.");
    }

    // The session must exist and be unexpired.
    const { data: session } = await admin
      .from("trial_sessions")
      .select("id, expires_at, status")
      .eq("token_hash", await sha256Hex(trialToken))
      .maybeSingle();
    if (!session || new Date(session.expires_at).getTime() < Date.now() || session.status === "expired") {
      return fail("INVALID_TRIAL", "Your trial session has expired. Please upload your sermon again.");
    }

    // Already has an account: send them to log in rather than spending a free export.
    const { data: profile } = await admin.from("profiles").select("id").ilike("email", displayEmail).limit(1);
    if ((profile ?? []).length > 0) {
      return fail("ACCOUNT_EXISTS", "That email already has an account. Please log in to export.", 409);
    }

    // Free export already used by this mailbox.
    const { data: used } = await admin
      .from("trial_emails")
      .select("id")
      .eq("normalized_email", email)
      .not("export_granted_at", "is", null)
      .limit(1);
    if ((used ?? []).length > 0) {
      return fail("EMAIL_USED", "That email has already used its free export. Create an account to keep building.", 409);
    }

    // Throttle emails per trial session.
    const { data: sent } = await admin
      .from("trial_emails")
      .select("verification_sent_at")
      .eq("session_id", session.id)
      .order("verification_sent_at", { ascending: false });
    const rows = sent ?? [];
    if (rows.length >= MAX_EMAILS_PER_SESSION) {
      return fail("TOO_MANY_EMAILS", "Too many verification emails for this session. Please check your inbox and spam folder.", 429);
    }
    const last = rows[0]?.verification_sent_at ? new Date(rows[0].verification_sent_at).getTime() : 0;
    if (Date.now() - last < RESEND_COOLDOWN_MS) {
      return fail("WAIT", "Please wait a minute before requesting another email.", 429);
    }

    // Create the verification record, then send.
    const verifyToken = newTrialToken();
    const { data: inserted, error: insertError } = await admin
      .from("trial_emails")
      .insert({
        session_id: session.id,
        normalized_email: email,
        display_email: displayEmail,
        verification_token_hash: await sha256Hex(verifyToken),
        verification_sent_at: new Date().toISOString(),
        marketing_consent: consent,
        consent_at: consent ? new Date().toISOString() : null,
      })
      .select("id")
      .single();
    if (insertError || !inserted) throw new Error(insertError?.message ?? "Could not save the request");

    const appOrigin = getTrustedAppOrigin(req, typeof body?.origin === "string" ? body.origin : null);
    const link = `${appOrigin}/trial/verify?token=${encodeURIComponent(verifyToken)}`;
    const subject = "Confirm your email to download your slides";
    const html = `<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;color:#1a1a1a">
<h2 style="margin:0 0 12px">Your slides are ready</h2>
<p>Confirm your email and your PowerPoint download unlocks.</p>
<p style="margin:24px 0"><a href="${escapeHtml(link)}" style="background:#1a1a1a;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none;display:inline-block">Confirm my email</a></p>
<p style="font-size:13px;color:#666">This link works once and expires in 24 hours. If you didn't ask for this, you can ignore this email.</p></div>`;
    const text = `Confirm your email to unlock your PowerPoint download:\n${link}\n\nThis link works once and expires in 24 hours. If you didn't ask for this, ignore this email.`;

    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${resendApiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `${resendFromName} <${resendFromEmail}>`, to: [displayEmail], subject, html, text }),
    });
    if (!res.ok) {
      console.error("[trial-request-export] Resend failed:", res.status, await res.text());
      await admin.from("trial_emails").delete().eq("id", inserted.id); // don't count a failed send
      return fail("EMAIL_FAILED", "We couldn't send the email. Please check the address and try again.", 502);
    }
    return json({ success: true, sent: true });
  } catch (error) {
    console.error("[trial-request-export] failed:", error instanceof Error ? error.message : error);
    return fail("INTERNAL", "Something went wrong. Please try again.", 500);
  }
});
