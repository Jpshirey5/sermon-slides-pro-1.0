import { describe, expect, it } from "vitest";
import {
  buildPlanByPriceIdMap,
  mapSubscriptionDeletedPayload,
  mapSubscriptionUpdatedPayload,
  resolveWebhookPlanMetadata,
  shouldNotifySubscriptionUpdate,
  validateWebhookRequest,
} from "../_shared/subscription-logic";

const planMap = buildPlanByPriceIdMap({
  coreMonthly: "price_core_m",
  coreAnnual: "price_core_a",
  teamMonthly: "price_team_m",
  teamAnnual: "price_team_a",
  unlimitedMonthly: "price_unlim_m",
  unlimitedAnnual: "price_unlim_a",
});

describe("stripe-webhook request validation", () => {
  it("returns 500 when Stripe key or webhook secret is missing", () => {
    expect(validateWebhookRequest({ stripeKey: "", webhookSecret: "whsec_1", signature: "t=1,v1=abc" })).toEqual({
      ok: false,
      status: 500,
      message: "Server misconfigured",
    });
    expect(validateWebhookRequest({ stripeKey: "sk_test", webhookSecret: "", signature: "t=1,v1=abc" })).toEqual({
      ok: false,
      status: 500,
      message: "Server misconfigured",
    });
  });

  it("returns 400 when stripe-signature header is missing", () => {
    expect(validateWebhookRequest({ stripeKey: "sk_test", webhookSecret: "whsec_1", signature: null })).toEqual({
      ok: false,
      status: 400,
      message: "Webhook signature verification failed",
    });
  });

  it("passes when config and signature header are present", () => {
    expect(validateWebhookRequest({ stripeKey: "sk_test", webhookSecret: "whsec_1", signature: "t=1,v1=abc" })).toEqual({
      ok: true,
    });
  });
});

describe("stripe-webhook plan and subscription event mapping", () => {
  it("maps public unlimited plans to team tier with unlimited seats", () => {
    expect(resolveWebhookPlanMetadata("price_unlim_m", planMap)).toEqual({
      planTier: "team",
      billingInterval: "monthly",
      maxAdditionalUsers: null,
    });
    expect(resolveWebhookPlanMetadata("price_unlim_a", planMap)).toEqual({
      planTier: "team",
      billingInterval: "annual",
      maxAdditionalUsers: null,
    });
  });

  it("maps legacy core and team plans and falls back to free for unknown prices", () => {
    expect(resolveWebhookPlanMetadata("price_core_m", planMap)).toEqual({
      planTier: "core",
      billingInterval: "monthly",
      maxAdditionalUsers: 2,
    });
    expect(resolveWebhookPlanMetadata("price_team_a", planMap)).toEqual({
      planTier: "team",
      billingInterval: "annual",
      maxAdditionalUsers: 9,
    });
    expect(resolveWebhookPlanMetadata("price_unknown", planMap)).toEqual({
      planTier: "free",
      billingInterval: null,
      maxAdditionalUsers: 0,
    });
    expect(resolveWebhookPlanMetadata(null, planMap)).toEqual({
      planTier: "free",
      billingInterval: null,
      maxAdditionalUsers: 0,
    });
  });

  it("maps active and trialing customer.subscription.updated events to active paid access", () => {
    const active = mapSubscriptionUpdatedPayload(
      {
        id: "sub_123",
        status: "active",
        current_period_end: 1767225600,
        items: { data: [{ price: { id: "price_unlim_m" } }] },
      },
      planMap,
    );
    expect(active.isActive).toBe(true);
    expect(active.accountUpdate).toEqual({
      plan_tier: "team",
      billing_interval: "monthly",
      max_additional_users: null,
      subscription_status: "active",
      signup_status: "active",
      stripe_subscription_id: "sub_123",
      subscription_period_end: "2026-01-01T00:00:00.000Z",
    });

    const trialing = mapSubscriptionUpdatedPayload(
      {
        id: "sub_trial",
        status: "trialing",
        current_period_end: 1767225600,
        items: { data: [{ price: { id: "price_core_a" } }] },
      },
      planMap,
    );
    expect(trialing.isActive).toBe(true);
    expect(trialing.accountUpdate.plan_tier).toBe("core");
    expect(trialing.accountUpdate.subscription_status).toBe("active");
  });

  it("downgrades past_due and unpaid subscription updates to free tier", () => {
    const pastDue = mapSubscriptionUpdatedPayload(
      {
        id: "sub_past_due",
        status: "past_due",
        current_period_end: null,
        items: { data: [{ price: { id: "price_unlim_m" } }] },
      },
      planMap,
    );
    expect(pastDue.isActive).toBe(false);
    expect(pastDue.accountUpdate).toEqual({
      plan_tier: "free",
      billing_interval: null,
      max_additional_users: 0,
      subscription_status: "past_due",
      stripe_subscription_id: "sub_past_due",
      subscription_period_end: null,
    });
  });

  it("triggers admin notifications on status changes, scheduled cancellations, and delinquent states", () => {
    expect(shouldNotifySubscriptionUpdate({ status: "active", cancel_at_period_end: false }, { status: "active" })).toBe(false);
    expect(shouldNotifySubscriptionUpdate({ status: "active", cancel_at_period_end: false }, { status: "trialing" })).toBe(true);
    expect(shouldNotifySubscriptionUpdate({ status: "active", cancel_at_period_end: true }, {})).toBe(true);
    expect(shouldNotifySubscriptionUpdate({ status: "active", cancel_at_period_end: false }, { cancel_at_period_end: true })).toBe(true);
    expect(shouldNotifySubscriptionUpdate({ status: "past_due", cancel_at_period_end: false }, {})).toBe(true);
    expect(shouldNotifySubscriptionUpdate({ status: "unpaid", cancel_at_period_end: false }, {})).toBe(true);
  });

  it("maps customer.subscription.deleted to canceled free account state", () => {
    expect(mapSubscriptionDeletedPayload()).toEqual({
      plan_tier: "free",
      billing_interval: null,
      max_additional_users: 0,
      subscription_status: "canceled",
    });
  });
});
