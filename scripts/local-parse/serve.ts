// LOCAL TESTING ONLY. Runs the Quick Build parse pipeline on this machine so a model
// can be tried from the localhost app without deploying anything.
//
// It runs the same steps as supabase/functions/parse-sermon-manuscript/index.ts
// (model parse, reference backstop, verses copied from the manuscript, public-domain
// lookup, sermon build) and skips the parts that need the service-role database key:
// plan/limit checks and usage logging. Nothing is written to the database.
//
// Run:  deno run --allow-net --allow-env --allow-read --env-file=.env scripts/local-parse/serve.ts
// Model: QUICK_BUILD_MODEL_ID (defaults to the parser's default, Haiku 4.5)

import { BEDROCK_MODEL_ID, parseManuscriptWithClaude, type ParserInput } from "../../supabase/functions/parse-sermon-manuscript/claudeParser.ts";
import { buildReferenceString, validateReferences, type ValidatedVerseBlock } from "../../supabase/functions/parse-sermon-manuscript/scriptureValidator.ts";
import { pullVersesFromManuscript } from "../../supabase/functions/parse-sermon-manuscript/manuscriptVerses.ts";
import { extractRefsFromText, mergeRefs, stripHtml } from "../../supabase/functions/parse-sermon-manuscript/refExtractor.ts";
import { buildSermon } from "../../supabase/functions/parse-sermon-manuscript/sermonBuilder.ts";
import { findCitation, htmlToText } from "../../supabase/functions/_shared/scripture-text/verbatim.ts";
import { detectTranslationNear } from "../../supabase/functions/_shared/scripture-text/translations.ts";

const PORT = Number(Deno.env.get("LOCAL_PARSE_PORT") ?? "54399");
const supabaseUrl = Deno.env.get("VITE_SUPABASE_URL") ?? "";
const anonKey = Deno.env.get("VITE_SUPABASE_PUBLISHABLE_KEY") ?? "";
const MAX_CHARS = 200_000;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ success: false, error_code: "INTERNAL", error_message: "POST only" }, 405);

  const started = Date.now();
  try {
    const authHeader = req.headers.get("Authorization") ?? "";
    const body = await req.json();
    const translation: string = typeof body?.translation === "string" && body.translation.trim() ? body.translation.trim() : "KJV";
    const fileBase64: string = typeof body?.file_base64 === "string" ? body.file_base64 : "";
    const manuscriptHtml: string = typeof body?.manuscript_html === "string" ? body.manuscript_html : "";
    const manuscriptText: string = typeof body?.manuscript_text === "string" ? body.manuscript_text : "";
    let pdfText: string = typeof body?.pdf_text === "string" ? body.pdf_text.slice(0, MAX_CHARS) : "";

    let input: ParserInput;
    let backstopText: string | null = null;
    if (fileBase64) {
      input = { kind: "pdf", base64: fileBase64 };
      if (!pdfText.trim()) {
        try {
          const { base64ToBytes, readPdfText } = await import("../../supabase/functions/parse-sermon-manuscript/pdfText.ts");
          pdfText = await readPdfText(base64ToBytes(fileBase64), MAX_CHARS);
        } catch { /* the browser normally sends the PDF text; fine to go without */ }
      }
      if (pdfText.trim()) backstopText = pdfText;
    } else if (manuscriptHtml.trim()) {
      input = { kind: "html", html: manuscriptHtml };
      backstopText = stripHtml(manuscriptHtml);
    } else if (manuscriptText.trim()) {
      input = { kind: "text", text: manuscriptText };
      backstopText = manuscriptText;
    } else {
      return json({ success: false, error_code: "INVALID_FILE", error_message: "No document in the request." }, 400);
    }

    const parsed = await parseManuscriptWithClaude(input);

    const modelRefs = parsed.data.scripture_references;
    const refs = backstopText
      ? mergeRefs(modelRefs, extractRefsFromText(backstopText).map((r) => ({ ...r, placement: "conclusion" as const })))
      : modelRefs;
    const backstopAdded = refs.slice(modelRefs.length);
    const warnings = [...parsed.warnings];
    if (backstopAdded.length > 0) {
      warnings.push(`Found ${backstopAdded.length} reference${backstopAdded.length === 1 ? "" : "s"} the parser couldn't place under a point (${backstopAdded.map((r) => r.raw_text).join(", ")}) — added at the end of the deck; check in Sermon Review`);
    }

    const manuscriptPlain = fileBase64 ? pdfText : manuscriptHtml.trim() ? htmlToText(manuscriptHtml) : manuscriptText;
    const pulled = pullVersesFromManuscript({
      manuscript: manuscriptPlain,
      refs,
      verseTexts: parsed.data.verse_texts ?? [],
      fallbackTranslation: translation,
    });

    const remaining = refs.map((_, i) => i).filter((i) => !pulled.has(i));
    const translationFor = new Map<number, string>();
    for (const i of remaining) {
      const at = findCitation(manuscriptPlain, refs[i].raw_text);
      const tagged = at >= 0 ? detectTranslationNear(manuscriptPlain, at, at + refs[i].raw_text.length) : null;
      translationFor.set(i, tagged ?? translation);
    }
    const byIndex = new Map<number, ValidatedVerseBlock | null>();
    const lookupWarnings: string[] = [];
    for (const t of new Set(translationFor.values())) {
      const group = remaining.filter((i) => translationFor.get(i) === t);
      const result = await validateReferences({
        refs: group.map((i) => refs[i]),
        translation: t,
        supabaseUrl,
        anonKey,
        authHeader,
        publicDomainOnly: true,
      });
      lookupWarnings.push(...result.warnings);
      group.forEach((refIndex, k) => {
        const block = result.aligned[k] ?? null;
        byIndex.set(refIndex, block ? { ...block, translation: t } : null);
      });
    }

    const validated: ValidatedVerseBlock[] = [];
    refs.forEach((ref, i) => {
      const fromManuscript = pulled.get(i);
      if (fromManuscript) {
        validated.push({
          reference: buildReferenceString(ref),
          text: fromManuscript.text,
          point_index: ref.point_index,
          subpoint_index: ref.subpoint_index,
          ...(ref.placement ? { placement: ref.placement } : {}),
          translation: fromManuscript.translation,
          source: "church",
        });
        return;
      }
      const block = byIndex.get(i);
      if (block) validated.push(block);
    });

    const needPasting = validated.filter((v) => v.needs_scripture).length;
    const pasteWarning = needPasting > 0
      ? [`${needPasting} verse${needPasting === 1 ? "" : "s"} need${needPasting === 1 ? "s" : ""} the text pasted in. Open each one in Sermon Review and paste it from your Bible.`]
      : [];
    const allWarnings = [...warnings, ...lookupWarnings, ...pasteWarning];

    const built = buildSermon({ parsed: parsed.data, validatedVerses: validated, translation });
    const ms = Date.now() - started;
    console.log(
      `[local-parse] ${BEDROCK_MODEL_ID} · ${(ms / 1000).toFixed(1)}s · ${parsed.tokens_used} tokens · ` +
        `${built.pointsCount} points, ${parsed.data.points.reduce((n, p) => n + p.subpoints.length, 0)} subpoints, ` +
        `${built.versesCount} verses (${pulled.size} from manuscript, ${needPasting} need pasting)`,
    );

    return json({
      parse_id: null,
      success: true,
      sermon_id: built.sermonId,
      title: built.title,
      series: built.series,
      presentation_date: built.presentationDate,
      campus_id: null,
      form_data: built.formData,
      points_count: built.pointsCount,
      verses_count: built.versesCount,
      verses_need_pasting: needPasting,
      verses_from_manuscript: pulled.size,
      parsing_duration_ms: ms,
      warnings: allWarnings,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[local-parse] failed:", message);
    return json({ success: false, error_code: "PARSE_FAILED", error_message: message }, 400);
  }
}

console.log(`[local-parse] model ${BEDROCK_MODEL_ID} — listening on http://localhost:${PORT} (no database writes)`);
Deno.serve({ hostname: "127.0.0.1", port: PORT }, handle);
