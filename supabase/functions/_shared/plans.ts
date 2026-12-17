// The single Sermon Slide Pro plan (unlimited users and campuses). New subscribers buy these
// prices; they map to the `team` tier in the database, which has no user cap and multi-campus
// enabled. Core/Team prices stay recognized so existing subscribers keep working.
// Price IDs are not secret; env vars can override them.

export const UNLIMITED_PRICE_MONTHLY =
  Deno.env.get("STRIPE_PRICE_UNLIMITED_MONTHLY") || "price_1UnTA1P2Yr0z0IcsHwOOOepE";
export const UNLIMITED_PRICE_ANNUAL =
  Deno.env.get("STRIPE_PRICE_UNLIMITED_ANNUAL") || "price_1UnTA2P2Yr0z0Icsu5AUmmAu";

/** Stripe coupon for trial visitors: 25% off the first payment of the annual plan. */
export const TRIAL_COUPON_ID = "TRIAL_FIRST_YEAR_25";
/** How long after the free download the offer stays valid. */
export const TRIAL_OFFER_HOURS = 48;
