export interface PlanMetadata {
  planTier: string;
  planLabel: string;
  billingInterval: "monthly" | "annual";
  maxAdditionalUsers: number | null;
}

export interface PlanPriceEnv {
  coreMonthly?: string | null;
  coreAnnual?: string | null;
  teamMonthly?: string | null;
  teamAnnual?: string | null;
  unlimitedMonthly: string;
  unlimitedAnnual: string;
}

export interface BetaAccountFields {
  is_beta_user?: boolean | null;
  beta_trial_ends_at?: string | null;
  beta_plan_tier?: string | null;
}

export interface BetaInfo {
  is_beta_user: boolean;
  beta_trial_active: boolean;
  beta_trial_ends_at: string | null;
  beta_trial_days_remaining: number | null;
  beta_plan_tier: string;
}

export interface SubscriptionItemLike {
  price?: {
    id?: string | null;
    product?: string | { id: string } | null;
    recurring?: { interval?: string | null } | null;
  } | null;
}

export interface SubscriptionLike {
  id: string;
  status: string;
  cancel_at_period_end?: boolean | null;
  cancel_at?: number | null;
  ended_at?: number | null;
  current_period_end?: number | null;
  items: { data: SubscriptionItemLike[] };
}

export interface UpcomingInvoiceLike {
  period_end?: number | null;
  next_payment_attempt?: number | null;
}

export function buildPlanByPriceIdMap(env: PlanPriceEnv): Map<string, PlanMetadata> {
  const entries: Array<[string | null | undefined, PlanMetadata]> = [
    [env.coreMonthly, { planTier: "core", planLabel: "Core", billingInterval: "monthly", maxAdditionalUsers: 2 }],
    [env.coreAnnual, { planTier: "core", planLabel: "Core", billingInterval: "annual", maxAdditionalUsers: 2 }],
    [env.teamMonthly, { planTier: "team", planLabel: "Team", billingInterval: "monthly", maxAdditionalUsers: 9 }],
    [env.teamAnnual, { planTier: "team", planLabel: "Team", billingInterval: "annual", maxAdditionalUsers: 9 }],
    [env.unlimitedMonthly, { planTier: "team", planLabel: "Sermon Slide Pro", billingInterval: "monthly", maxAdditionalUsers: null }],
    [env.unlimitedAnnual, { planTier: "team", planLabel: "Sermon Slide Pro", billingInterval: "annual", maxAdditionalUsers: null }],
  ];
  return new Map(
    entries.filter((entry): entry is [string, PlanMetadata] => Boolean(entry[0])),
  );
}

export function resolvePlanMetadataFromMap(
  priceId: string | null | undefined,
  planMap: Map<string, PlanMetadata>,
): PlanMetadata | null {
  if (!priceId) return null;
  return planMap.get(priceId) || null;
}

export function resolveWebhookPlanMetadata(
  priceId: string | null | undefined,
  planMap: Map<string, PlanMetadata>,
): { planTier: string; billingInterval: "monthly" | "annual" | null; maxAdditionalUsers: number | null } {
  const resolved = resolvePlanMetadataFromMap(priceId, planMap);
  if (!resolved) {
    return { planTier: "free", billingInterval: null, maxAdditionalUsers: 0 };
  }
  return {
    planTier: resolved.planTier,
    billingInterval: resolved.billingInterval,
    maxAdditionalUsers: resolved.maxAdditionalUsers,
  };
}

export function validateWebhookRequest(input: {
  stripeKey?: string | null;
  webhookSecret?: string | null;
  signature?: string | null;
}): { ok: true } | { ok: false; status: number; message: string } {
  if (!input.stripeKey || !input.webhookSecret) {
    return { ok: false, status: 500, message: "Server misconfigured" };
  }
  if (!input.signature) {
    return { ok: false, status: 400, message: "Webhook signature verification failed" };
  }
  return { ok: true };
}

export function mapSubscriptionUpdatedPayload(
  sub: SubscriptionLike,
  planMap: Map<string, PlanMetadata>,
) {
  const status = sub.status;
  const isActive = status === "active" || status === "trialing";
  const priceId = sub.items.data[0]?.price?.id ?? null;
  const planMeta = resolveWebhookPlanMetadata(priceId, planMap);
  const subscriptionEnd =
    typeof sub.current_period_end === "number"
      ? new Date(sub.current_period_end * 1000).toISOString()
      : null;

  return {
    isActive,
    subscriptionEnd,
    accountUpdate: {
      plan_tier: isActive ? planMeta.planTier : "free",
      billing_interval: isActive ? planMeta.billingInterval : null,
      max_additional_users: isActive ? planMeta.maxAdditionalUsers : 0,
      subscription_status: isActive ? "active" : status,
      ...(isActive ? { signup_status: "active" } : {}),
      stripe_subscription_id: sub.id,
      subscription_period_end: subscriptionEnd,
    },
  };
}

export function shouldNotifySubscriptionUpdate(
  sub: { status: string; cancel_at_period_end?: boolean | null },
  previous?: { status?: string; cancel_at_period_end?: boolean } | null,
): boolean {
  const notifyStatusChanged = Boolean(previous?.status && previous.status !== sub.status);
  const notifyCancellationChanged = typeof previous?.cancel_at_period_end !== "undefined";
  return Boolean(
    notifyStatusChanged ||
      notifyCancellationChanged ||
      sub.cancel_at_period_end ||
      sub.status === "past_due" ||
      sub.status === "unpaid",
  );
}

export function mapSubscriptionDeletedPayload() {
  return {
    plan_tier: "free",
    billing_interval: null,
    max_additional_users: 0,
    subscription_status: "canceled",
  } as const;
}

export function computeBetaInfo(account: BetaAccountFields | null | undefined, nowMs = Date.now()): BetaInfo {
  const trialEndsAt = account?.beta_trial_ends_at || null;
  const trialEndsMs = trialEndsAt ? new Date(trialEndsAt).getTime() : NaN;
  const daysRemaining = Number.isNaN(trialEndsMs)
    ? null
    : Math.max(0, Math.ceil((trialEndsMs - nowMs) / (24 * 60 * 60 * 1000)));
  const trialActive = Boolean(account?.is_beta_user && trialEndsAt && trialEndsMs >= nowMs);

  return {
    is_beta_user: Boolean(account?.is_beta_user),
    beta_trial_active: trialActive,
    beta_trial_ends_at: trialEndsAt,
    beta_trial_days_remaining: daysRemaining,
    beta_plan_tier: account?.beta_plan_tier || "free",
  };
}

export function selectCurrentSubscription<T extends SubscriptionLike>(subscriptions: readonly T[]): T | undefined {
  return subscriptions.find(
    (sub) => sub.status === "active" || sub.status === "trialing" || sub.status === "past_due",
  );
}

export function resolveSubscriptionPeriodEnd(
  sub: Pick<SubscriptionLike, "cancel_at_period_end" | "cancel_at" | "ended_at" | "current_period_end">,
  upcomingInvoice?: UpcomingInvoiceLike | null,
): string | null {
  if (sub.cancel_at_period_end) {
    const explicitCancelTimestamp =
      typeof sub.cancel_at === "number"
        ? sub.cancel_at
        : typeof sub.ended_at === "number"
        ? sub.ended_at
        : typeof sub.current_period_end === "number"
        ? sub.current_period_end
        : null;
    return explicitCancelTimestamp ? new Date(explicitCancelTimestamp * 1000).toISOString() : null;
  }

  const nextInvoiceTimestamp =
    typeof upcomingInvoice?.period_end === "number"
      ? upcomingInvoice.period_end
      : typeof upcomingInvoice?.next_payment_attempt === "number"
      ? upcomingInvoice.next_payment_attempt
      : null;

  if (nextInvoiceTimestamp) {
    return new Date(nextInvoiceTimestamp * 1000).toISOString();
  }

  if (typeof sub.current_period_end === "number") {
    return new Date(sub.current_period_end * 1000).toISOString();
  }

  return null;
}

export function resolveActiveSubscriptionPlan(
  sub: SubscriptionLike,
  planMap: Map<string, PlanMetadata>,
) {
  const firstPrice = sub.items.data[0]?.price;
  const priceId = firstPrice?.id ?? null;
  const productId = firstPrice?.product ?? null;
  const resolved = resolvePlanMetadataFromMap(priceId, planMap);

  if (resolved) {
    return {
      productId,
      priceId,
      billingInterval: resolved.billingInterval,
      planLabel: resolved.planLabel,
      planTier: resolved.planTier,
      maxAdditionalUsers: resolved.maxAdditionalUsers,
    };
  }

  const recurringInterval = firstPrice?.recurring?.interval;
  const billingInterval: "monthly" | "annual" | null =
    recurringInterval === "year" ? "annual" : recurringInterval === "month" ? "monthly" : null;

  return {
    productId,
    priceId,
    billingInterval,
    planLabel: "Free",
    planTier: "free",
    maxAdditionalUsers: 0,
  };
}

export function resolveBetaMaxAdditionalUsers(betaPlanTier: string): number {
  return betaPlanTier === "team" ? 9 : betaPlanTier === "core" ? 2 : 0;
}
