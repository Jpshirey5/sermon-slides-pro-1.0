import { assertEquals } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import { isDisposableEmail, isValidEmail, normalizeEmail } from "./emailHelpers.ts";

Deno.test("normalizeEmail: lowercases, strips +tag and gmail dots", () => {
  assertEquals(normalizeEmail("  John.Shirey+test@Gmail.com "), "johnshirey@gmail.com");
  assertEquals(normalizeEmail("j.o.h.n@googlemail.com"), "john@gmail.com");
  assertEquals(normalizeEmail("pastor.bob+a@church.org"), "pastor.bob@church.org");
});

Deno.test("normalizeEmail: rejects non-emails", () => {
  assertEquals(normalizeEmail("nope"), "");
  assertEquals(normalizeEmail("a@b"), "");
  assertEquals(normalizeEmail("+x@gmail.com"), "");
  assertEquals(normalizeEmail(""), "");
});

Deno.test("isValidEmail: length cap", () => {
  assertEquals(isValidEmail(`${"a".repeat(250)}@x.co`), false);
  assertEquals(isValidEmail("a@x.co"), true);
});

Deno.test("isDisposableEmail: blocks known and subdomain, allows normal", () => {
  assertEquals(isDisposableEmail("x@mailinator.com"), true);
  assertEquals(isDisposableEmail("x@foo.mailinator.com"), true);
  assertEquals(isDisposableEmail("x@gmail.com"), false);
  assertEquals(isDisposableEmail("x@notmailinator.com"), false);
});
