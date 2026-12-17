// FREE TRIAL — marks a trial session as claimed once its deck has been saved to the
// visitor's new account. Needs a signed-in user. The server-side copy of the deck is then
// dropped (the account holds it now) and the session is kept briefly, then purged.

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.2";
import { sha256Hex } from "../trial-parse/helpers.ts";

const ALLOWED_ORIGINS = [
  "https://sermonslidepro.com",
  "https://www.sermonslidepro.com",
  "http://localhost:8080",
  "http://localhost:5173",
];

serve(async (req) => {
  const origin = req.headers.get("origin") ?? "";
  const corsHeaders = {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : "https://sermonslidepro.com",
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ success: false, error_code: "INTERNAL" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceRoleKey) return json({ success: false, error_code: "INTERNAL" }, 500);
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

  try {
    const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: userData, error: userError } = await admin.auth.getUser(jwt);
    if (userError || !userData?.user) return json({ success: false, error_code: "AUTH_FAILED" }, 401);

    const body = await req.json().catch(() => ({}));
    const trialToken = typeof body?.trial_token === "string" ? body.trial_token : "";
    if (!trialToken) return json({ success: false, error_code: "INVALID_TRIAL" }, 400);

    const { data: session } = await admin
      .from("trial_sessions")
      .select("id, status, claimed_user_id")
      .eq("token_hash", await sha256Hex(trialToken))
      .maybeSingle();
    if (!session) return json({ success: false, error_code: "INVALID_TRIAL" }, 404);
    // Already claimed by someone else: refuse. By the same user: idempotent success.
    if (session.status === "claimed") {
      return json(session.claimed_user_id === userData.user.id ? { success: true } : { success: false, error_code: "ALREADY_CLAIMED" }, session.claimed_user_id === userData.user.id ? 200 : 409);
    }

    await admin.from("trial_sessions").update({ status: "claimed", claimed_user_id: userData.user.id }).eq("id", session.id);
    await admin.from("trial_parses").delete().eq("session_id", session.id);
    return json({ success: true });
  } catch (error) {
    console.error("[trial-claim] failed:", error instanceof Error ? error.message : error);
    return json({ success: false, error_code: "INTERNAL" }, 500);
  }
});
