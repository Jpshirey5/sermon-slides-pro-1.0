// Free trial: validates a file, reads it in the browser, and asks trial-parse for the deck.

import { useCallback, useState } from "react";
import { validateFile } from "@/lib/quick-build/validateFile";
import { extractDocument } from "@/lib/quick-build/extractText";
import { getDeviceId, saveTrial } from "@/lib/trial/storage";
import { isTrialFailure, trialParse } from "@/lib/trial/api";

export type TrialPhase = "idle" | "reading" | "parsing" | "error";

export interface TrialParseResult {
  token: string;
  expiresAt: string;
  title: string;
  series: string | null;
  date: string;
  formData: any;
  versesFromManuscript: number;
  versesNeedPasting: number;
  warnings: string[];
}

export function useTrialParse() {
  const [phase, setPhase] = useState<TrialPhase>("idle");
  const [error, setError] = useState<{ code: string; message: string } | null>(null);

  const reset = useCallback(() => {
    setPhase("idle");
    setError(null);
  }, []);

  const run = useCallback(
    async (file: File, translation: string, turnstileToken: string): Promise<TrialParseResult | null> => {
      setError(null);
      const validation = validateFile(file);
      if (!validation.valid) {
        setError({ code: validation.errorCode || "INVALID_FILE", message: validation.errorMessage || "Invalid file" });
        setPhase("error");
        return null;
      }
      setPhase("reading");
      let document;
      try {
        document = await extractDocument(file);
      } catch (err) {
        setError({
          code: "EXTRACTION_FAILED",
          message:
            err instanceof Error
              ? `We couldn't read your file. ${err.message}`
              : "We couldn't read your file. Try saving it in a different format and uploading again.",
        });
        setPhase("error");
        return null;
      }

      setPhase("parsing");
      const documentBody =
        document.kind === "pdf"
          ? { file_base64: document.base64, pdf_text: document.text }
          : { manuscript_html: document.html };
      const res = await trialParse({
        ...documentBody,
        file_name: file.name,
        translation,
        device_id: getDeviceId(),
        turnstile_token: turnstileToken,
      });
      if (isTrialFailure(res)) {
        setError({ code: res.error_code, message: res.error_message });
        setPhase("error");
        return null;
      }

      const result: TrialParseResult = {
        token: res.trial_token,
        expiresAt: res.trial_expires_at,
        title: res.title,
        series: res.series,
        date: res.presentation_date,
        formData: res.form_data,
        versesFromManuscript: res.verses_from_manuscript ?? 0,
        versesNeedPasting: res.verses_need_pasting ?? 0,
        warnings: (res.warnings ?? []).filter((w) => !/need(s)? the text pasted in/.test(w)),
      };
      saveTrial({
        token: result.token,
        expiresAt: result.expiresAt,
        title: result.title,
        series: result.series,
        date: result.date,
        formData: result.formData,
      });
      setPhase("idle");
      return result;
    },
    [],
  );

  return { phase, error, run, reset };
}
