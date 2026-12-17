// Free trial: after signup, save the visitor's trial deck into their new account.
// The deck comes from this browser's storage; the server is told so it can drop its copy.

import { supabase } from "@/integrations/supabase/client";
import { savePresentation, saveEditorSlides } from "@/lib/presentations";
import { clearTrial, loadTrial } from "@/lib/trial/storage";

/** Returns the new sermon id, or null when there was nothing to claim or saving failed. */
export async function claimTrialDeck(): Promise<string | null> {
  const trial = loadTrial();
  if (!trial || !trial.formData?.points?.length) return null;

  const sermonId = crypto.randomUUID();
  const savedId = await savePresentation({
    id: sermonId,
    title: trial.title || "Untitled sermon",
    series: trial.series,
    presentationDate: trial.date,
    date: trial.date,
    slides: 0,
    lastModified: "Just now",
    creationMode: "quick_build",
    data: { ...trial.formData, title: trial.title, series: trial.series, date: trial.date },
  });
  if (!savedId) return null;

  // Keep the visitor's edits and styling: the slides they saw become the saved deck.
  if (trial.slides?.length) await saveEditorSlides(savedId, trial.slides).catch(() => undefined);

  // Best effort: the deck is already safe in the account.
  await supabase.functions.invoke("trial-claim", { body: { trial_token: trial.token } }).catch(() => undefined);
  clearTrial();
  return savedId;
}
