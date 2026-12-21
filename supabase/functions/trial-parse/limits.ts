export const MAX_MANUSCRIPT_CHARS = 200_000;
export const MAX_HTML_CHARS = 400_000;
export const MAX_PDF_BYTES = 10 * 1024 * 1024;
export const TRIAL_LIFETIME_DAYS = 3;
export const DEFAULT_MAX_PER_IP = 3;
export const DEFAULT_MAX_PER_DEVICE = 2;
export const DEFAULT_DAILY_PARSE_CAP = 500;
export const MAX_EMAILS_PER_SESSION = 3;
export const RESEND_COOLDOWN_MS = 60_000;

export interface TrialLimitRejection {
  error_code: string;
  error_message: string;
  status: number;
}

export function evaluateTrialInput(input: {
  fileBase64: string;
  manuscriptHtml: string;
}): { ok: true; kind: "pdf" | "html" } | { ok: false; rejection: TrialLimitRejection } {
  if (input.fileBase64) {
    if (Math.floor(input.fileBase64.length * 0.75) > MAX_PDF_BYTES) {
      return {
        ok: false,
        rejection: {
          error_code: "FILE_TOO_LARGE",
          error_message: "Your file is too large. Please upload a file under 10MB.",
          status: 400,
        },
      };
    }
    return { ok: true, kind: "pdf" };
  }

  if (input.manuscriptHtml.trim()) {
    if (input.manuscriptHtml.length > MAX_HTML_CHARS) {
      return {
        ok: false,
        rejection: {
          error_code: "FILE_TOO_LARGE",
          error_message: "Your manuscript is too long. Please trim it and upload again.",
          status: 400,
        },
      };
    }
    return { ok: true, kind: "html" };
  }

  return {
    ok: false,
    rejection: {
      error_code: "INVALID_FILE",
      error_message: "We couldn't read your file. Try saving it in a different format and uploading again.",
      status: 400,
    },
  };
}

export function evaluateTrialParseLimits(input: {
  deviceExportUsedCount: number;
  ipSessionCount: number;
  deviceSessionCount: number;
  maxPerIp?: number;
  maxPerDevice?: number;
  dailyBudgetAllowed: boolean;
}): TrialLimitRejection | null {
  const maxPerIp = input.maxPerIp ?? DEFAULT_MAX_PER_IP;
  const maxPerDevice = input.maxPerDevice ?? DEFAULT_MAX_PER_DEVICE;

  if (input.deviceExportUsedCount > 0) {
    return {
      error_code: "TRIAL_USED",
      error_message: "You've already used your free deck. Create an account to keep building as many sermons as you like.",
      status: 403,
    };
  }

  if (input.ipSessionCount >= maxPerIp || input.deviceSessionCount >= maxPerDevice) {
    return {
      error_code: "TRIAL_LIMIT",
      error_message: "You've already tried Quick Build today. Create an account to build as many sermons as you like.",
      status: 429,
    };
  }

  if (!input.dailyBudgetAllowed) {
    return {
      error_code: "TRIAL_PAUSED",
      error_message: "Free trials are full for today. Please come back tomorrow, or create an account to start now.",
      status: 503,
    };
  }

  return null;
}

export function computeTrialExpiresAt(nowMs = Date.now(), lifetimeDays = TRIAL_LIFETIME_DAYS): string {
  return new Date(nowMs + lifetimeDays * 24 * 60 * 60 * 1000).toISOString();
}

export function isTrialSessionExpired(
  session: { expires_at: string; status?: string | null } | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!session) return true;
  if (session.status === "expired") return true;
  const expiresMs = new Date(session.expires_at).getTime();
  return Number.isNaN(expiresMs) || expiresMs < nowMs;
}

export function evaluateTrialExportThrottle(input: {
  sentTimestampsMs: readonly number[];
  maxEmailsPerSession?: number;
  cooldownMs?: number;
  nowMs?: number;
}): TrialLimitRejection | null {
  const maxEmails = input.maxEmailsPerSession ?? MAX_EMAILS_PER_SESSION;
  const cooldownMs = input.cooldownMs ?? RESEND_COOLDOWN_MS;
  const nowMs = input.nowMs ?? Date.now();

  if (input.sentTimestampsMs.length >= maxEmails) {
    return {
      error_code: "TOO_MANY_EMAILS",
      error_message: "Too many verification emails for this session. Please check your inbox and spam folder.",
      status: 429,
    };
  }

  const last = input.sentTimestampsMs[0] ?? 0;
  if (last > 0 && nowMs - last < cooldownMs) {
    return {
      error_code: "WAIT",
      error_message: "Please wait a minute before requesting another email.",
      status: 429,
    };
  }

  return null;
}
