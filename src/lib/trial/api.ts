// Free trial: calls to the guest edge functions. No login; the site's public key is used.

import { supabase } from "@/integrations/supabase/client";

export interface TrialFailure {
  success: false;
  error_code: string;
  error_message: string;
}

export const isTrialFailure = (r: unknown): r is TrialFailure =>
  Boolean(r) && (r as { success?: boolean }).success === false;

async function call<T>(name: string, body: Record<string, unknown>): Promise<T | TrialFailure> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  let payload: any = data ?? null;
  if (error) {
    const ctx: any = (error as any).context;
    if (ctx && typeof ctx.json === "function") {
      try {
        payload = await ctx.json();
      } catch {
        payload = null;
      }
    }
  }
  if (!payload) {
    return { success: false, error_code: "INTERNAL", error_message: "We couldn't reach the server. Please try again." };
  }
  return payload as T | TrialFailure;
}

export interface TrialParseSuccess {
  success: true;
  trial_token: string;
  trial_expires_at: string;
  title: string;
  series: string | null;
  presentation_date: string;
  form_data: any;
  points_count: number;
  verses_count: number;
  verses_from_manuscript?: number;
  verses_need_pasting?: number;
  warnings: string[];
}

export const trialParse = (body: Record<string, unknown>) => call<TrialParseSuccess>("trial-parse", body);

export const trialRequestExport = (trialToken: string, email: string, marketingConsent: boolean) =>
  call<{ success: true; sent: true }>("trial-request-export", {
    trial_token: trialToken,
    email,
    marketing_consent: marketingConsent,
    origin: window.location.origin,
  });

export const trialExportStatus = (trialToken: string) =>
  call<{ success: true; granted: boolean; email: string | null }>("trial-verify-email", { trial_token: trialToken });

export const trialVerifyLink = (verificationToken: string) =>
  call<{ success: true; granted: true; email: string }>("trial-verify-email", { verification_token: verificationToken });
