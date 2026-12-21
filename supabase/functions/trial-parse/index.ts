// FREE TRIAL — a visitor with no account uploads a manuscript and gets the full deck back.
//
// Cost and abuse controls, in order: bot check (Turnstile), input size/type, per-IP and
// per-device daily limits, and a global daily budget. The parse uses the same pipeline as
// the paid Quick Build, pinned to the trial model, with no per-user hints.
//
// Nothing here gives a visitor an export (PowerPoint, PDF or ProPresenter): that needs a verified email (see the
// trial-request-export function). The deck is also held server-side so it can be claimed
// when the visitor signs up. Only the extracted deck is stored, never the manuscript.

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.2";
import { runParsePipeline } from "../parse-sermon-manuscript/pipeline.ts";
import type { ParserInput } from "../parse-sermon-manuscript/claudeParser.ts";
import { base64ToBytes, readPdfText } from "../parse-sermon-manuscript/pdfText.ts";
import { clientIp, hashWithSalt, intFromEnv, newTrialToken, sha256Hex, verifyTurnstile } from "./helpers.ts";
import {
  computeTrialExpiresAt,
  DEFAULT_DAILY_PARSE_CAP,
  DEFAULT_MAX_PER_DEVICE,
  DEFAULT_MAX_PER_IP,
  evaluateTrialInput,
  evaluateTrialParseLimits,
  MAX_MANUSCRIPT_CHARS,
  TRIAL_LIFETIME_DAYS,
} from "./limits.ts";

// The trial pins its own model so changing the paid model never changes trial cost.
const TRIAL_MODEL_ID = Deno.env.get("QUICK_BUILD_TRIAL_MODEL_ID") ?? "us.anthropic.claude-haiku-4-5-20251001-v1:0";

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
  const fail = (error_code: string, error_message: string, status = 400) =>
    json({ success: false, error_code, error_message }, status);

  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return fail("INTERNAL", "Method not allowed", 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const salt = Deno.env.get("TRIAL_HASH_SALT") ?? "";
  if (!supabaseUrl || !anonKey || !serviceRoleKey || !salt) {
    return fail("INTERNAL", "The free trial isn't available right now.", 500);
  }
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const startedAt = Date.now();
  let reserved = false;
  try {
    const body = await req.json().catch(() => ({}));
    const ip = clientIp(req.headers);

    // 1. Bot check.
    const turnstile = await verifyTurnstile(typeof body?.turnstile_token === "string" ? body.turnstile_token : "", ip);
    if (!turnstile.ok) {
      if (turnstile.reason === "not_configured") return fail("INTERNAL", "The free trial isn't available right now.", 500);
      return fail("BOT_CHECK_FAILED", "We couldn't verify you're a person. Please refresh the page and try again.", 400);
    }

    // 2. Input: same document types and size limits as the paid app.
    const translation: string = typeof body?.translation === "string" && body.translation.trim() ? body.translation.trim() : "KJV";
    const fileBase64: string = typeof body?.file_base64 === "string" ? body.file_base64 : "";
    const manuscriptHtml: string = typeof body?.manuscript_html === "string" ? body.manuscript_html : "";
    let pdfText: string = typeof body?.pdf_text === "string" ? body.pdf_text.slice(0, MAX_MANUSCRIPT_CHARS) : "";

    const inputCheck = evaluateTrialInput({ fileBase64, manuscriptHtml });
    if (!inputCheck.ok) {
      return fail(inputCheck.rejection.error_code, inputCheck.rejection.error_message, inputCheck.rejection.status);
    }
    let input: ParserInput;
    if (inputCheck.kind === "pdf") {
      input = { kind: "pdf", base64: fileBase64 };
      if (!pdfText.trim()) pdfText = await readPdfText(base64ToBytes(fileBase64), MAX_MANUSCRIPT_CHARS);
    } else {
      input = { kind: "html", html: manuscriptHtml };
    }

    // 3. Per-IP and per-device limits (soft signals; counted only for successful parses).
    const deviceId = typeof body?.device_id === "string" ? body.device_id.slice(0, 128) : "";
    const ipHash = ip ? await hashWithSalt(ip, salt) : null;
    const deviceHash = deviceId ? await hashWithSalt(deviceId, salt) : null;

    // One free deck per person: a browser that already received its free download can't build another.
    let deviceExportUsedCount = 0;
    if (deviceHash) {
      const { count: usedCount, error: usedError } = await admin
        .from("trial_emails")
        .select("id", { count: "exact", head: true })
        .eq("device_hash", deviceHash)
        .not("export_granted_at", "is", null);
      if (usedError) throw new Error(usedError.message);
      deviceExportUsedCount = usedCount ?? 0;
    }

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const maxPerIp = intFromEnv("TRIAL_MAX_PER_IP", DEFAULT_MAX_PER_IP);
    const maxPerDevice = intFromEnv("TRIAL_MAX_PER_DEVICE", DEFAULT_MAX_PER_DEVICE);
    const countSince = async (column: "ip_hash" | "device_hash", value: string) => {
      const { count, error } = await admin
        .from("trial_sessions")
        .select("id", { count: "exact", head: true })
        .eq(column, value)
        .gte("created_at", since);
      if (error) throw new Error(error.message);
      return count ?? 0;
    };
    const ipSessionCount = ipHash ? await countSince("ip_hash", ipHash) : 0;
    const deviceSessionCount = deviceHash ? await countSince("device_hash", deviceHash) : 0;

    const preBudgetRejection = evaluateTrialParseLimits({
      deviceExportUsedCount,
      ipSessionCount,
      deviceSessionCount,
      maxPerIp,
      maxPerDevice,
      dailyBudgetAllowed: true,
    });
    if (preBudgetRejection) {
      return fail(preBudgetRejection.error_code, preBudgetRejection.error_message, preBudgetRejection.status);
    }

    // 4. Global daily budget: atomic, so concurrent visitors can't overshoot the cap.
    const cap = intFromEnv("TRIAL_DAILY_PARSE_CAP", DEFAULT_DAILY_PARSE_CAP);
    const { data: allowed, error: reserveError } = await admin.rpc("trial_reserve_parse", { p_cap: cap });
    if (reserveError) throw new Error(reserveError.message);
    const budgetRejection = evaluateTrialParseLimits({
      deviceExportUsedCount,
      ipSessionCount,
      deviceSessionCount,
      maxPerIp,
      maxPerDevice,
      dailyBudgetAllowed: Boolean(allowed),
    });
    if (budgetRejection) {
      return fail(budgetRejection.error_code, budgetRejection.error_message, budgetRejection.status);
    }
    reserved = true;

    // 5. Parse with the shared pipeline. Public domain verse lookups need no signed-in user.
    const run = await runParsePipeline({
      input,
      pdfText,
      translation,
      supabaseUrl,
      anonKey,
      authHeader: `Bearer ${anonKey}`,
      modelId: TRIAL_MODEL_ID,
    });
    const { parsed, built } = run;

    // 6. Hold the deck server-side (for claim on signup) and give the visitor a token.
    const token = newTrialToken();
    const expiresAt = computeTrialExpiresAt(Date.now(), TRIAL_LIFETIME_DAYS);
    const { data: session, error: sessionError } = await admin
      .from("trial_sessions")
      .insert({
        token_hash: await sha256Hex(token),
        ip_hash: ipHash,
        device_hash: deviceHash,
        model_id: parsed.model_id,
        prompt_version: parsed.prompt_version,
        tokens_used: parsed.tokens_used,
        points_detected: built.pointsCount,
        verses_detected: built.versesCount,
        expires_at: expiresAt,
      })
      .select("id")
      .single();
    if (sessionError || !session) throw new Error(sessionError?.message ?? "Could not save the trial");
    const { error: parseError } = await admin.from("trial_parses").insert({
      session_id: session.id,
      title: built.title,
      form_data: built.formData,
      expires_at: expiresAt,
    });
    if (parseError) {
      await admin.from("trial_sessions").delete().eq("id", session.id);
      throw new Error(parseError.message);
    }
    reserved = false; // the parse succeeded, so the reservation stays counted

    return json({
      success: true,
      trial_token: token,
      trial_expires_at: expiresAt,
      parse_id: null,
      sermon_id: built.sermonId,
      title: built.title,
      series: built.series,
      presentation_date: built.presentationDate,
      campus_id: null,
      form_data: built.formData,
      points_count: built.pointsCount,
      verses_count: built.versesCount,
      verses_need_pasting: run.versesNeedPasting,
      verses_from_manuscript: run.versesFromManuscript,
      parsing_duration_ms: Date.now() - startedAt,
      warnings: run.warnings,
    });
  } catch (error) {
    if (reserved) {
      try {
        await admin.rpc("trial_release_parse");
      } catch {
        // budget accounting only
      }
    }
    const message = error instanceof Error ? error.message : "Internal server error";
    console.error("[trial-parse] failed:", message);
    const looksLikeParseError = /Parser|Claude|JSON|Bedrock/i.test(message);
    return fail(
      looksLikeParseError ? "PARSE_FAILED" : "INTERNAL",
      looksLikeParseError
        ? "Something went wrong while reading your sermon. Please try again."
        : "Something went wrong. Please try again.",
    );
  }
});
