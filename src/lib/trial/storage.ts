// Free trial: what the browser remembers so a refresh doesn't lose the deck.
// Only the extracted deck and an opaque token are kept, never the manuscript.

import type { SlideData } from "@/lib/export-pptx";

const KEY = "ssp_trial_v1";
const DEVICE_KEY = "ssp_trial_device";

export interface StoredTrial {
  token: string;
  expiresAt: string;
  title: string;
  series: string | null;
  date: string;
  formData: any;
  /** The finished slides as the visitor has styled and edited them. Built from formData on first view. */
  slides?: SlideData[];
  /** The confirmed email, used to pre-fill signup. Kept in this browser only, never in a URL. */
  email?: string;
  /** When the free download was first seen unlocked; the signup offer runs 24 hours from here. */
  grantedAt?: string;
  exported?: boolean;
}

export function getDeviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return "";
  }
}

export function loadTrial(): StoredTrial | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredTrial;
    if (!parsed?.token || new Date(parsed.expiresAt).getTime() < Date.now()) {
      localStorage.removeItem(KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveTrial(trial: StoredTrial): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(trial));
  } catch {
    // storage full or blocked: the deck still works for this visit
  }
}

const USED_KEY = "ssp_trial_used_v1";

/** Remembers, after the deck itself is gone, that this browser already got its free deck. */
export function markTrialUsed(): void {
  try {
    if (!localStorage.getItem(USED_KEY)) localStorage.setItem(USED_KEY, new Date().toISOString());
  } catch {
    // ignore
  }
}

export function hasUsedTrial(): boolean {
  try {
    return Boolean(localStorage.getItem(USED_KEY));
  } catch {
    return false;
  }
}

export function clearTrial(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}
