// Email normalization and disposable-domain blocking for the free trial export gate.

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Common throwaway providers. Not exhaustive: it stops the casual "new address each time"
// path, while the per-IP/device grant limit covers the rest.
const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com", "guerrillamail.com", "guerrillamail.net", "guerrillamail.org", "guerrillamailblock.com",
  "sharklasers.com", "grr.la", "10minutemail.com", "10minutemail.net", "tempmail.com", "temp-mail.org",
  "temp-mail.io", "tempmail.net", "tempmailo.com", "throwawaymail.com", "yopmail.com", "yopmail.net",
  "trashmail.com", "trashmail.net", "getnada.com", "nada.email", "maildrop.cc", "dispostable.com",
  "fakeinbox.com", "mailnesia.com", "mintemail.com", "mohmal.com", "emailondeck.com", "moakt.com",
  "burnermail.io", "spamgourmet.com", "mytemp.email", "tmpmail.org", "tmpmail.net", "discard.email",
  "inboxkitten.com", "mail.tm", "1secmail.com", "1secmail.net", "1secmail.org", "dropmail.me",
  "harakirimail.com", "tempinbox.com", "mailcatch.com", "spambox.us", "33mail.com", "anonaddy.com",
]);

export function isValidEmail(email: string): boolean {
  return email.length <= 254 && EMAIL_PATTERN.test(email);
}

/**
 * One canonical form per mailbox: lowercase, "+tag" removed, and for Gmail the dots in
 * the name removed (googlemail.com is treated as gmail.com). Returns "" if not an email.
 */
export function normalizeEmail(raw: string): string {
  const email = String(raw ?? "").trim().toLowerCase();
  if (!isValidEmail(email)) return "";
  const at = email.lastIndexOf("@");
  let local = email.slice(0, at);
  let domain = email.slice(at + 1);
  const plus = local.indexOf("+");
  if (plus >= 0) local = local.slice(0, plus);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replaceAll(".", "");
  if (!local) return "";
  return `${local}@${domain}`;
}

export function isDisposableEmail(email: string): boolean {
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  if (DISPOSABLE_DOMAINS.has(domain)) return true;
  // Subdomains of a blocked domain (a@x.mailinator.com).
  for (const blocked of DISPOSABLE_DOMAINS) if (domain.endsWith(`.${blocked}`)) return true;
  return false;
}
