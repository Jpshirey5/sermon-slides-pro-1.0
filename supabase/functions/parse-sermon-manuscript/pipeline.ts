// Quick Build parse pipeline shared by the paid function (index.ts), the free-trial
// function (trial-parse) and the local tester (scripts/local-parse/serve.ts).
//
// Given a manuscript, it runs the model parse, the regex reference backstop, copies
// verses word for word from the manuscript, looks up public domain verses for the
// rest, and builds the sermon. It does no auth, plan checks or database writes:
// callers own those.

import {
  parseManuscriptWithClaude,
  type ClaudeParseResult,
  type ParsedScriptureRef,
  type ParserInput,
} from "./claudeParser.ts";
import { buildReferenceString, validateReferences, type ValidatedVerseBlock } from "./scriptureValidator.ts";
import { pullVersesFromManuscript } from "./manuscriptVerses.ts";
import { extractRefsFromText, mergeRefs, stripHtml } from "./refExtractor.ts";
import { buildSermon } from "./sermonBuilder.ts";
import { findCitation, htmlToText } from "../_shared/scripture-text/verbatim.ts";
import { detectTranslationNear } from "../_shared/scripture-text/translations.ts";

export interface PipelineOptions {
  input: ParserInput;
  /** The PDF's own text (PDF input only). Verses are copied from it. */
  pdfText?: string;
  translation: string;
  /** Used for public domain verse lookups. */
  supabaseUrl: string;
  anonKey: string;
  /** Authorization header sent to scripture-lookup. Public domain lookups need no signed-in user. */
  authHeader: string;
  userFormatHints?: string;
  /** Overrides the parser's default model for this run. */
  modelId?: string;
}

export interface PipelineResult {
  parsed: ClaudeParseResult;
  /** Model refs plus regex-backstop refs, in document order. */
  refs: ParsedScriptureRef[];
  built: ReturnType<typeof buildSermon>;
  validated: ValidatedVerseBlock[];
  /** Every warning to show the user, in order. */
  warnings: string[];
  versesFromManuscript: number;
  versesNeedPasting: number;
}

export async function runParsePipeline(options: PipelineOptions): Promise<PipelineResult> {
  const { input, translation, supabaseUrl, anonKey, authHeader } = options;
  const pdfText = options.pdfText ?? "";

  const parsed = await parseManuscriptWithClaude(input, {
    userFormatHints: options.userFormatHints,
    modelId: options.modelId,
  });

  // The document's own text: used for the reference backstop and to copy verses from.
  let backstopText: string | null = null;
  let manuscriptPlain: string;
  if (input.kind === "pdf") {
    manuscriptPlain = pdfText;
    if (pdfText.trim()) backstopText = pdfText;
  } else if (input.kind === "html") {
    manuscriptPlain = htmlToText(input.html);
    backstopText = stripHtml(input.html);
  } else {
    manuscriptPlain = input.text;
    backstopText = input.text;
  }

  // Deterministic backstop: regex-extract references from the document text and union
  // them with the model's refs so a citation is never silently absent. Backstop-only
  // refs have no point placement, so they render at the end of the deck and each one
  // is surfaced as a warning.
  const modelRefs = parsed.data.scripture_references;
  const refs = backstopText
    ? mergeRefs(
        modelRefs,
        extractRefsFromText(backstopText).map((r) => ({ ...r, placement: "conclusion" as const })),
      )
    : modelRefs;
  const backstopAdded = refs.slice(modelRefs.length);
  const extractionWarnings = [...parsed.warnings];
  if (backstopAdded.length > 0) {
    extractionWarnings.push(
      `Found ${backstopAdded.length} reference${backstopAdded.length === 1 ? "" : "s"} the parser couldn't place under a point (${backstopAdded.map((r) => r.raw_text).join(", ")}) — added at the end of the deck; check in Sermon Review`,
    );
  }

  // Verses written out in the manuscript are copied from it, word for word, in any
  // translation. Only references with no text in the manuscript are looked up, and
  // only in public domain translations; the rest are marked for the church to paste.
  const pulled = pullVersesFromManuscript({
    manuscript: manuscriptPlain,
    refs,
    verseTexts: parsed.data.verse_texts ?? [],
    fallbackTranslation: translation,
  });

  // References with no verse text in the manuscript: use the translation written beside
  // the reference (e.g. "Hebrews 6:19 (NIV)"), else the upload translation.
  const remainingIndexes = refs.map((_, i) => i).filter((i) => !pulled.has(i));
  const translationFor = new Map<number, string>();
  for (const i of remainingIndexes) {
    const at = findCitation(manuscriptPlain, refs[i].raw_text);
    const tagged = at >= 0 ? detectTranslationNear(manuscriptPlain, at, at + refs[i].raw_text.length) : null;
    translationFor.set(i, tagged ?? translation);
  }
  const byIndex = new Map<number, ValidatedVerseBlock | null>();
  const lookupWarnings: string[] = [];
  for (const t of new Set(translationFor.values())) {
    const group = remainingIndexes.filter((i) => translationFor.get(i) === t);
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

  const versesNeedPasting = validated.filter((v) => v.needs_scripture).length;
  const pasteWarning = versesNeedPasting > 0
    ? [`${versesNeedPasting} verse${versesNeedPasting === 1 ? "" : "s"} need${versesNeedPasting === 1 ? "s" : ""} the text pasted in. Open each one in Sermon Review and paste it from your Bible.`]
    : [];

  const built = buildSermon({ parsed: parsed.data, validatedVerses: validated, translation });

  return {
    parsed,
    refs,
    built,
    validated,
    warnings: [...extractionWarnings, ...lookupWarnings, ...pasteWarning],
    versesFromManuscript: pulled.size,
    versesNeedPasting,
  };
}
