import { assert, assertEquals, assertNotEquals } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import { clientIp, hashWithSalt, intFromEnv, newTrialToken, sha256Hex, verifyTurnstile } from "./helpers.ts";

Deno.test("clientIp: prefers cf-connecting-ip, then first x-forwarded-for, else empty", () => {
  assertEquals(clientIp(new Headers({ "cf-connecting-ip": "1.2.3.4", "x-forwarded-for": "9.9.9.9" })), "1.2.3.4");
  assertEquals(clientIp(new Headers({ "x-forwarded-for": "5.6.7.8, 10.0.0.1" })), "5.6.7.8");
  assertEquals(clientIp(new Headers()), "");
});

Deno.test("sha256Hex: known vector", async () => {
  assertEquals(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

Deno.test("hashWithSalt: depends on the salt and is stable", async () => {
  const a = await hashWithSalt("1.2.3.4", "salt-one");
  assertEquals(a, await hashWithSalt("1.2.3.4", "salt-one"));
  assertNotEquals(a, await hashWithSalt("1.2.3.4", "salt-two"));
  assert(!a.includes("1.2.3.4"));
});

Deno.test("newTrialToken: long, URL-safe, unique", () => {
  const a = newTrialToken();
  const b = newTrialToken();
  assertNotEquals(a, b);
  assert(a.length >= 43);
  assert(/^[A-Za-z0-9_-]+$/.test(a));
});

Deno.test("intFromEnv: falls back for missing or invalid values", () => {
  Deno.env.set("TRIAL_TEST_INT", "7");
  assertEquals(intFromEnv("TRIAL_TEST_INT", 3), 7);
  Deno.env.set("TRIAL_TEST_INT", "abc");
  assertEquals(intFromEnv("TRIAL_TEST_INT", 3), 3);
  Deno.env.delete("TRIAL_TEST_INT");
  assertEquals(intFromEnv("TRIAL_TEST_INT", 3), 3);
});

Deno.test("verifyTurnstile: fails closed with no secret, bypass only when explicitly set", async () => {
  Deno.env.delete("TURNSTILE_SECRET_KEY");
  Deno.env.delete("TRIAL_TURNSTILE_BYPASS");
  assertEquals(await verifyTurnstile("token", "1.2.3.4"), { ok: false, reason: "not_configured" });
  Deno.env.set("TRIAL_TURNSTILE_BYPASS", "1");
  assertEquals(await verifyTurnstile("", ""), { ok: true });
  Deno.env.delete("TRIAL_TURNSTILE_BYPASS");
  Deno.env.set("TURNSTILE_SECRET_KEY", "x");
  assertEquals(await verifyTurnstile("", "1.2.3.4"), { ok: false, reason: "missing" });
  Deno.env.delete("TURNSTILE_SECRET_KEY");
});
