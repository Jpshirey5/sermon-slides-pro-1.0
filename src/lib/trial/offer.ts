// The free-trial signup offer: 25% off the first year of the annual plan, for 24 hours after the
// visitor's free download unlocked. This is only for display; the server re-checks the trial token
// and download time before it applies the Stripe coupon.

import { getPlanById } from "@/lib/subscriptionPlans";
import { loadTrial } from "@/lib/trial/storage";

export const TRIAL_OFFER_HOURS = 24;
export const TRIAL_OFFER_PERCENT = 25;

export interface TrialOffer {
  active: boolean;
  hoursLeft: number;
  annualPrice: string;
  monthlyPrice: string;
  firstYearPrice: string;
  annualPriceId: string;
}

export function getTrialOffer(grantedAt?: string | null): TrialOffer | null {
  const annual = getPlanById("unlimited_annual");
  const monthly = getPlanById("unlimited_monthly");
  const granted = grantedAt ?? loadTrial()?.grantedAt;
  if (!annual || !monthly || !granted) return null;
  const msLeft = new Date(granted).getTime() + TRIAL_OFFER_HOURS * 3_600_000 - Date.now();
  const amount = Number(annual.displayPrice.replace(/[^0-9.]/g, ""));
  return {
    active: msLeft > 0,
    hoursLeft: Math.max(1, Math.ceil(msLeft / 3_600_000)),
    annualPrice: annual.displayPrice,
    monthlyPrice: monthly.displayPrice,
    firstYearPrice: `$${(amount * (1 - TRIAL_OFFER_PERCENT / 100)).toFixed(2)}`,
    annualPriceId: annual.priceId,
  };
}
