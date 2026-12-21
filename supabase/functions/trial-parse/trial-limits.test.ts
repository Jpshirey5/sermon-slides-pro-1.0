import { describe, expect, it } from "vitest";
import {
  computeTrialExpiresAt,
  evaluateTrialExportThrottle,
  evaluateTrialInput,
  evaluateTrialParseLimits,
  isTrialSessionExpired,
  MAX_HTML_CHARS,
  MAX_PDF_BYTES,
  TRIAL_LIFETIME_DAYS,
} from "./limits";

describe("trial-parse input limits", () => {
  it("accepts valid PDF and HTML manuscripts within size caps", () => {
    expect(evaluateTrialInput({ fileBase64: "AAAA", manuscriptHtml: "" })).toEqual({ ok: true, kind: "pdf" });
    expect(evaluateTrialInput({ fileBase64: "", manuscriptHtml: "<p>Sermon notes</p>" })).toEqual({ ok: true, kind: "html" });
  });

  it("rejects oversized PDFs, oversized HTML manuscripts, and empty uploads", () => {
    const oversizedPdf = "A".repeat(Math.ceil((MAX_PDF_BYTES + 1024) / 0.75));
    const pdfRes = evaluateTrialInput({ fileBase64: oversizedPdf, manuscriptHtml: "" });
    expect(pdfRes.ok).toBe(false);
    if (!pdfRes.ok) expect(pdfRes.rejection.error_code).toBe("FILE_TOO_LARGE");

    const htmlRes = evaluateTrialInput({ fileBase64: "", manuscriptHtml: "a".repeat(MAX_HTML_CHARS + 1) });
    expect(htmlRes.ok).toBe(false);
    if (!htmlRes.ok) expect(htmlRes.rejection.error_code).toBe("FILE_TOO_LARGE");

    const emptyRes = evaluateTrialInput({ fileBase64: "", manuscriptHtml: "   " });
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) expect(emptyRes.rejection.error_code).toBe("INVALID_FILE");
  });
});

describe("trial-parse free deck and daily rate limits", () => {
  it("blocks a device that already used its one free deck with 403 TRIAL_USED", () => {
    const res = evaluateTrialParseLimits({
      deviceExportUsedCount: 1,
      ipSessionCount: 0,
      deviceSessionCount: 0,
      dailyBudgetAllowed: true,
    });
    expect(res).toMatchObject({ error_code: "TRIAL_USED", status: 403 });
  });

  it("enforces default per-IP (3/day) and per-device (2/day) parse limits with 429 TRIAL_LIMIT", () => {
    expect(
      evaluateTrialParseLimits({
        deviceExportUsedCount: 0,
        ipSessionCount: 3,
        deviceSessionCount: 0,
        dailyBudgetAllowed: true,
      }),
    ).toMatchObject({ error_code: "TRIAL_LIMIT", status: 429 });

    expect(
      evaluateTrialParseLimits({
        deviceExportUsedCount: 0,
        ipSessionCount: 1,
        deviceSessionCount: 2,
        dailyBudgetAllowed: true,
      }),
    ).toMatchObject({ error_code: "TRIAL_LIMIT", status: 429 });
  });

  it("returns 503 TRIAL_PAUSED when the global daily cap is exhausted", () => {
    expect(
      evaluateTrialParseLimits({
        deviceExportUsedCount: 0,
        ipSessionCount: 1,
        deviceSessionCount: 1,
        dailyBudgetAllowed: false,
      }),
    ).toMatchObject({ error_code: "TRIAL_PAUSED", status: 503 });
  });

  it("allows parsing when all limits are within bounds", () => {
    expect(
      evaluateTrialParseLimits({
        deviceExportUsedCount: 0,
        ipSessionCount: 2,
        deviceSessionCount: 1,
        dailyBudgetAllowed: true,
      }),
    ).toBeNull();
  });
});

describe("3-day trial deck lifetime and export email throttling", () => {
  it("sets trial expiration to exactly 3 days and detects expired sessions", () => {
    const startMs = Date.parse("2026-12-21T10:00:00.000Z");
    const expiresAt = computeTrialExpiresAt(startMs);
    expect(TRIAL_LIFETIME_DAYS).toBe(3);
    expect(expiresAt).toBe("2026-12-24T10:00:00.000Z");

    expect(isTrialSessionExpired({ expires_at: expiresAt, status: "active" }, startMs + 1000)).toBe(false);
    expect(isTrialSessionExpired({ expires_at: expiresAt, status: "expired" }, startMs + 1000)).toBe(true);
    expect(isTrialSessionExpired({ expires_at: expiresAt, status: "active" }, Date.parse(expiresAt) + 1)).toBe(true);
    expect(isTrialSessionExpired(null, startMs)).toBe(true);
  });

  it("throttles verification emails after 3 sends per session or within the 60s cooldown", () => {
    const nowMs = 1_700_000_000_000;
    expect(evaluateTrialExportThrottle({ sentTimestampsMs: [], nowMs })).toBeNull();
    expect(evaluateTrialExportThrottle({ sentTimestampsMs: [nowMs - 61_000], nowMs })).toBeNull();
    expect(evaluateTrialExportThrottle({ sentTimestampsMs: [nowMs - 30_000], nowMs })).toMatchObject({
      error_code: "WAIT",
      status: 429,
    });
    expect(
      evaluateTrialExportThrottle({
        sentTimestampsMs: [nowMs - 120_000, nowMs - 240_000, nowMs - 360_000],
        nowMs,
      }),
    ).toMatchObject({
      error_code: "TOO_MANY_EMAILS",
      status: 429,
    });
  });
});
