// Free trial helpers: hashing, client identification, trial tokens and the bot check.
// Pure where possible so they can be unit tested.

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A salted hash, so raw IPs and device ids are never stored. */
export function hashWithSalt(value: string, salt: string): Promise<string> {
  return sha256Hex(`${salt}:${value}`);
}

/**
 * The visitor's IP as Cloudflare/Supabase report it. Prefers cf-connecting-ip, then the
 * first x-forwarded-for entry. Returns "" when neither is present.
 */
export function clientIp(headers: Headers): string {
  const cf = headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "";
}

/** A random, unguessable token for the visitor to hold. Only its hash is stored. */
export function newTrialToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function intFromEnv(name: string, fallback: number): number {
  const parsed = Number.parseInt(Deno.env.get(name) ?? "", 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export type TurnstileResult = { ok: true } | { ok: false; reason: "missing" | "failed" | "not_configured" };

/**
 * Verifies a Cloudflare Turnstile token. Fails closed: with no secret configured the
 * check fails, unless TRIAL_TURNSTILE_BYPASS=1 is set (local testing only).
 */
export async function verifyTurnstile(token: string, ip: string): Promise<TurnstileResult> {
  if (Deno.env.get("TRIAL_TURNSTILE_BYPASS") === "1") return { ok: true };
  const secret = Deno.env.get("TURNSTILE_SECRET_KEY") ?? "";
  if (!secret) return { ok: false, reason: "not_configured" };
  if (!token) return { ok: false, reason: "missing" };
  try {
    const form = new URLSearchParams({ secret, response: token });
    if (ip) form.set("remoteip", ip);
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form,
    });
    const data = await res.json();
    return data?.success === true ? { ok: true } : { ok: false, reason: "failed" };
  } catch {
    return { ok: false, reason: "failed" };
  }
}
