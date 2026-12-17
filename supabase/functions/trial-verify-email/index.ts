// FREE TRIAL — step 2 of the export gate, two modes in one function:
//
//  { verification_token }  The visitor opened the emailed link (possibly on another device).
//                          Verifies the email and records the one free export grant.
//  { trial_token }         The page that holds the deck asks whether its export is unlocked.
//
// One grant per mailbox (unique index) and a cap on grants per IP/device per day, so a fresh
// address on the same device still counts.

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.2";
import { clientIp, hashWithSalt, intFromEnv, sha256Hex } from "../trial-parse/helpers.ts";

const ALLOWED_ORIGINS = [
  "https://sermonslidepro.com",
  "https://www.sermonslidepro.com",
  "http://localhost:8080",
  "http://localhost:5173",
];
const LINK_LIFETIME_MS = 24 * 60 * 60 * 1000;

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
  const salt = Deno.env.get("TRIAL_HASH_SALT") ?? "";
  if (!supabaseUrl || !serviceRoleKey || !salt) return fail("INTERNAL", "Verification isn't available right now.", 500);
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

  try {
    const body = await req.json().catch(() => ({}));
    const verificationToken = typeof body?.verification_token === "string" ? body.verification_token : "";
    const trialToken = typeof body?.trial_token === "string" ? body.trial_token : "";

    // Mode B: status poll from the page holding the deck.
    if (!verificationToken && trialToken) {
      const { data: session } = await admin
        .from("trial_sessions")
        .select("id, expires_at")
        .eq("token_hash", await sha256Hex(trialToken))
        .maybeSingle();
      if (!session || new Date(session.expires_at).getTime() < Date.now()) {
        return fail("INVALID_TRIAL", "Your trial session has expired.");
      }
      const { data: granted } = await admin
        .from("trial_emails")
        .select("display_email, export_granted_at")
        .eq("session_id", session.id)
        .not("export_granted_at", "is", null)
        .limit(1);
      const row = (granted ?? [])[0];
      return json({ success: true, granted: Boolean(row), email: row?.display_email ?? null });
    }

    // Mode A: verify the emailed link.
    if (!verificationToken) return fail("INVALID_LINK", "This link isn't valid.");
    const { data: row } = await admin
      .from("trial_emails")
      .select("id, session_id, normalized_email, display_email, verification_sent_at, verified_at, export_granted_at")
      .eq("verification_token_hash", await sha256Hex(verificationToken))
      .maybeSingle();
    if (!row) return fail("INVALID_LINK", "This link isn't valid or has already been used.");
    if (row.export_granted_at) return json({ success: true, granted: true, email: row.display_email, already: true });
    if (!row.verification_sent_at || Date.now() - new Date(row.verification_sent_at).getTime() > LINK_LIFETIME_MS) {
      return fail("LINK_EXPIRED", "This link has expired. Please request a new one.");
    }

    const { data: session } = await admin
      .from("trial_sessions")
      .select("id, expires_at")
      .eq("id", row.session_id)
      .maybeSingle();
    if (!session || new Date(session.expires_at).getTime() < Date.now()) {
      return fail("INVALID_TRIAL", "Your trial session has expired. Please upload your sermon again.");
    }

    // Grants per IP/device in the last 24h (the verifier's IP, plus the session's own hashes).
    const ip = clientIp(req.headers);
    const verifierIpHash = ip ? await hashWithSalt(ip, salt) : null;
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: sessionHashes } = await admin
      .from("trial_sessions")
      .select("ip_hash, device_hash")
      .eq("id", session.id)
      .single();
    const maxGrants = intFromEnv("TRIAL_MAX_GRANTS_PER_DAY", 2);
    const hashChecks: Array<["ip_hash" | "device_hash", string | null | undefined]> = [
      ["ip_hash", sessionHashes?.ip_hash],
      ["ip_hash", verifierIpHash],
      ["device_hash", sessionHashes?.device_hash],
    ];
    for (const [column, value] of hashChecks) {
      if (!value) continue;
      const { data: peers } = await admin.from("trial_sessions").select("id").eq(column, value).gte("created_at", since);
      const ids = (peers ?? []).map((p: { id: string }) => p.id);
      if (ids.length === 0) continue;
      const { count } = await admin
        .from("trial_emails")
        .select("id", { count: "exact", head: true })
        .in("session_id", ids)
        .not("export_granted_at", "is", null);
      if ((count ?? 0) >= maxGrants) {
        return fail("GRANT_LIMIT", "Free exports from this device are used up for today. Create an account to keep going.", 429);
      }
    }

    // One free deck per person: this browser already earned a free download with another email.
    if (sessionHashes?.device_hash) {
      const { count: deviceGrants } = await admin
        .from("trial_emails")
        .select("id", { count: "exact", head: true })
        .eq("device_hash", sessionHashes.device_hash)
        .not("export_granted_at", "is", null);
      if ((deviceGrants ?? 0) > 0) {
        return fail("DEVICE_USED", "This browser has already used its free download. Create an account to keep building.", 409);
      }
    }

    // Grant. The unique index on normalized_email (where granted) stops a double grant.
    const now = new Date().toISOString();
    const { error: grantError } = await admin
      .from("trial_emails")
      .update({
        verified_at: now,
        export_granted_at: now,
        verification_token_hash: null,
        device_hash: sessionHashes?.device_hash ?? null,
        ip_hash: sessionHashes?.ip_hash ?? null,
      })
      .eq("id", row.id);
    if (grantError) {
      if (grantError.code === "23505") {
        return fail("EMAIL_USED", "That email has already used its free export.", 409);
      }
      throw new Error(grantError.message);
    }
    await admin.from("trial_sessions").update({ status: "email_verified" }).eq("id", session.id);
    return json({ success: true, granted: true, email: row.display_email });
  } catch (error) {
    console.error("[trial-verify-email] failed:", error instanceof Error ? error.message : error);
    return fail("INTERNAL", "Something went wrong. Please try again.", 500);
  }
});
