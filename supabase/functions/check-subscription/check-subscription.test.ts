import { describe, expect, it } from "vitest";
import {
  buildPlanByPriceIdMap,
  computeBetaInfo,
  resolveActiveSubscriptionPlan,
  resolveBetaMaxAdditionalUsers,
  resolveSubscriptionPeriodEnd,
  selectCurrentSubscription,
} from "../_shared/subscription-logic";

const planMap = buildPlanByPriceIdMap({
  coreMonthly: "price_core_m",
  coreAnnual: "price_core_a",
  teamMonthly: "price_team_m",
  teamAnnual: "price_team_a",
  unlimitedMonthly: "price_unlim_m",
  unlimitedAnnual: "price_unlim_a",
});

describe("check-subscription plan resolution", () => {
  it("resolves public Sermon Slide Pro monthly and annual plans with unlimited seats", () => {
    const monthly = resolveActiveSubscriptionPlan(
      {
        id: "sub_1",
        status: "active",
        items: { data: [{ price: { id: "price_unlim_m", product: "prod_ssp", recurring: { interval: "month" } } }] },
      },
      planMap,
    );
    expect(monthly).toEqual({
      productId: "prod_ssp",
      priceId: "price_unlim_m",
      billingInterval: "monthly",
      planLabel: "Sermon Slide Pro",
      planTier: "team",
      maxAdditionalUsers: null,
    });

    const annual = resolveActiveSubscriptionPlan(
      {
        id: "sub_2",
        status: "active",
        items: { data: [{ price: { id: "price_unlim_a", product: "prod_ssp", recurring: { interval: "year" } } }] },
      },
      planMap,
    );
    expect(annual.billingInterval).toBe("annual");
    expect(annual.planLabel).toBe("Sermon Slide Pro");
    expect(annual.maxAdditionalUsers).toBeNull();
  });

  it("keeps legacy Core and Team plans working with their seat caps", () => {
    const core = resolveActiveSubscriptionPlan(
      {
        id: "sub_core",
        status: "active",
        items: { data: [{ price: { id: "price_core_m", product: "prod_core" } }] },
      },
      planMap,
    );
    expect(core).toMatchObject({ planTier: "core", planLabel: "Core", maxAdditionalUsers: 2 });

    const team = resolveActiveSubscriptionPlan(
      {
        id: "sub_team",
        status: "active",
        items: { data: [{ price: { id: "price_team_a", product: "prod_team" } }] },
      },
      planMap,
    );
    expect(team).toMatchObject({ planTier: "team", planLabel: "Team", billingInterval: "annual", maxAdditionalUsers: 9 });
  });

  it("falls back to Free tier while preserving recurring interval for unknown price IDs", () => {
    const unknown = resolveActiveSubscriptionPlan(
      {
        id: "sub_unknown",
        status: "active",
        items: { data: [{ price: { id: "price_other", product: "prod_other", recurring: { interval: "year" } } }] },
      },
      planMap,
    );
    expect(unknown).toEqual({
      productId: "prod_other",
      priceId: "price_other",
      billingInterval: "annual",
      planLabel: "Free",
      planTier: "free",
      maxAdditionalUsers: 0,
    });
  });
});

describe("check-subscription selection, renewal dates, and beta access", () => {
  it("selects active, trialing, or past_due subscriptions and skips canceled ones", () => {
    const picked = selectCurrentSubscription([
      { id: "sub_old", status: "canceled", items: { data: [] } },
      { id: "sub_live", status: "trialing", items: { data: [] } },
    ]);
    expect(picked?.id).toBe("sub_live");

    const none = selectCurrentSubscription([
      { id: "sub_1", status: "canceled", items: { data: [] } },
      { id: "sub_2", status: "incomplete_expired", items: { data: [] } },
    ]);
    expect(none).toBeUndefined();
  });

  it("resolves cancellation end dates using cancel_at, then ended_at, then current_period_end", () => {
    expect(
      resolveSubscriptionPeriodEnd({
        cancel_at_period_end: true,
        cancel_at: 1767225600,
        ended_at: 1767312000,
        current_period_end: 1767398400,
      }),
    ).toBe("2026-01-01T00:00:00.000Z");

    expect(
      resolveSubscriptionPeriodEnd({
        cancel_at_period_end: true,
        cancel_at: null,
        ended_at: null,
        current_period_end: 1767398400,
      }),
    ).toBe("2026-01-03T00:00:00.000Z");
  });

  it("prefers upcoming invoice preview period_end for active renewals and falls back to current_period_end", () => {
    expect(
      resolveSubscriptionPeriodEnd(
        { cancel_at_period_end: false, current_period_end: 1767225600 },
        { period_end: 1769904000, next_payment_attempt: 1769990400 },
      ),
    ).toBe("2026-02-01T00:00:00.000Z");

    expect(
      resolveSubscriptionPeriodEnd(
        { cancel_at_period_end: false, current_period_end: 1767225600 },
        null,
      ),
    ).toBe("2026-01-01T00:00:00.000Z");
  });

  it("computes active and expired beta trial states and seat limits", () => {
    const nowMs = Date.parse("2026-12-21T12:00:00.000Z");
    const activeBeta = computeBetaInfo(
      {
        is_beta_user: true,
        beta_trial_ends_at: "2026-12-24T12:00:00.000Z",
        beta_plan_tier: "team",
      },
      nowMs,
    );
    expect(activeBeta).toEqual({
      is_beta_user: true,
      beta_trial_active: true,
      beta_trial_ends_at: "2026-12-24T12:00:00.000Z",
      beta_trial_days_remaining: 3,
      beta_plan_tier: "team",
    });

    const expiredBeta = computeBetaInfo(
      {
        is_beta_user: true,
        beta_trial_ends_at: "2026-12-20T12:00:00.000Z",
        beta_plan_tier: "core",
      },
      nowMs,
    );
    expect(expiredBeta.beta_trial_active).toBe(false);
    expect(expiredBeta.beta_trial_days_remaining).toBe(0);

    expect(resolveBetaMaxAdditionalUsers("team")).toBe(9);
    expect(resolveBetaMaxAdditionalUsers("core")).toBe(2);
    expect(resolveBetaMaxAdditionalUsers("free")).toBe(0);
  });
});
