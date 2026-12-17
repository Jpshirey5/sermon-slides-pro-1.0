// FREE TRIAL — guest builder. No account: upload a manuscript, review and edit the full deck,
// then verify an email to unlock one free PowerPoint export.

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Link } from "react-router-dom";
import { Loader2, UploadCloud, AlertTriangle, Download, Mail, CheckCircle2, ChevronDown, Play } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TrialDeckEditor } from "@/components/trial/TrialDeckEditor";
import { SlideCanvas, slideNeedsVerse } from "@/components/trial/SlideCanvas";
import type { SlideData } from "@/lib/export-pptx";
import { gradientPresets } from "@/components/BackgroundPicker";
import { DEFAULT_TRANSLATION } from "@/lib/translations";
import { ACCEPTED_EXTENSIONS } from "@/lib/quick-build/constants";
import { exportToPowerPoint } from "@/lib/export-pptx";
import { exportToPdf } from "@/lib/export-pdf";
import { exportAsProBundle, validateSlidesForExport } from "@/services/proPresenterExport";
import { generateSlidesFromPresentation } from "@/lib/slide-generation";
import type { SermonPresentation } from "@/lib/presentations";
import QuickBuildProgressIndicator from "@/components/quick-build/QuickBuildProgressIndicator";
import TurnstileWidget, { TURNSTILE_SITE_KEY } from "@/components/trial/TurnstileWidget";
import { useTrialParse } from "@/hooks/useTrialParse";
import { getTrialOffer } from "@/lib/trial/offer";
import { clearTrial, hasUsedTrial, loadTrial, markTrialUsed, saveTrial, type StoredTrial } from "@/lib/trial/storage";
import { isTrialFailure, trialExportStatus, trialRequestExport } from "@/lib/trial/api";

type Scripture = {
  reference: string;
  text?: string;
  verses?: { text: string; verse: number }[];
  source?: "church" | "lookup";
  needsScripture?: boolean;
  translation?: string;
};

type ExportFormat = "pptx" | "pdf" | "probundle";
const EXPORT_LABELS: Record<ExportFormat, string> = { pptx: "PowerPoint", pdf: "PDF", probundle: "ProPresenter" };

// The finished-looking default: a deep blue gradient with white serif text. (The paid editor starts
// transparent for ProPresenter overlays, which looks unfinished in a preview.)
const TRIAL_BACKGROUND = gradientPresets.find((g) => g.name === "Deep Blue")?.value ?? "linear-gradient(135deg, #1e3a5f 0%, #0d1b2a 100%)";

const stripQuotes = (s: string) => s.replace(/^["\u201C](.*)["\u201D]$/s, "$1");

const Try = () => {
  const [deck, setDeck] = useState<StoredTrial | null>(() => loadTrial());
  const translation = DEFAULT_TRANSLATION;
  const [dragActive, setDragActive] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [selected, setSelected] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [emailOpen, setEmailOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [consent, setConsent] = useState(false);
  const [sending, setSending] = useState(false);
  const [emailSent, setEmailSent] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [granted, setGranted] = useState(false);
  const [grantedEmail, setGrantedEmail] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const dragCounter = useRef(0);
  const { phase, error, run, reset } = useTrialParse();

  const step = phase === "reading" ? 1 : phase === "parsing" ? 2 : 0;
  const busy = phase === "reading" || phase === "parsing";
  const needsBotCheck = Boolean(TURNSTILE_SITE_KEY);

  // On load and whenever the deck changes, find out whether the export is already unlocked
  // (the email link is often opened on a different device).
  useEffect(() => {
    if (!deck) return;
    let cancelled = false;
    trialExportStatus(deck.token).then((res) => {
      if (cancelled) return;
      if (!isTrialFailure(res) && res.granted) {
        setGranted(true);
        setGrantedEmail(res.email);
        if (res.email) persist({ ...deck, email: res.email, grantedAt: deck.grantedAt ?? new Date().toISOString() });
      } else if (isTrialFailure(res) && res.error_code === "INVALID_TRIAL") {
        clearTrial();
        setDeck(null);
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deck?.token]);

  // While waiting for the email to be confirmed, check every few seconds.
  useEffect(() => {
    if (!emailSent || granted || !deck) return;
    const id = window.setInterval(async () => {
      const res = await trialExportStatus(deck.token);
      if (!isTrialFailure(res) && res.granted) {
        setGranted(true);
        setGrantedEmail(res.email);
        if (res.email) persist({ ...deck, email: res.email, grantedAt: deck.grantedAt ?? new Date().toISOString() });
      }
    }, 4000);
    return () => window.clearInterval(id);
  }, [emailSent, granted, deck]);

  const startWithFile = async (file: File) => {
    const result = await run(file, translation, turnstileToken);
    setTurnstileReset((n) => n + 1);
    setTurnstileToken("");
    if (!result) return;
    setDeck({
      token: result.token,
      expiresAt: result.expiresAt,
      title: result.title,
      series: result.series,
      date: result.date,
      formData: result.formData,
    });
    if (result.versesFromManuscript || result.versesNeedPasting) {
      toast.success(
        `${result.versesFromManuscript} verse${result.versesFromManuscript === 1 ? "" : "s"} pulled from your manuscript.` +
          (result.versesNeedPasting ? ` ${result.versesNeedPasting} need pasting.` : ""),
      );
    }
  };

  const persist = useCallback((next: StoredTrial) => {
    setDeck(next);
    saveTrial(next);
  }, []);

  const presentation = useMemo<SermonPresentation | null>(() => {
    if (!deck) return null;
    return {
      id: "trial",
      title: deck.title,
      series: deck.series,
      presentationDate: deck.date,
      date: deck.date,
      slides: 0,
      lastModified: "Just now",
      creationMode: "quick_build",
      data: { ...deck.formData, title: deck.title, series: deck.series, date: deck.date },
    };
  }, [deck]);

  // Build the finished slides the first time the deck is shown (including decks saved before this
  // view existed). From then on the visitor's edits are the deck.
  useEffect(() => {
    if (!deck || deck.slides || !presentation) return;
    const generated = generateSlidesFromPresentation(presentation).map((slide) => ({ ...slide, background: TRIAL_BACKGROUND }));
    persist({ ...deck, slides: generated });
  }, [deck, presentation, persist]);

  // Once the free download unlocks, remember it in this browser even after the deck is deleted.
  useEffect(() => {
    if (deck?.grantedAt) markTrialUsed();
  }, [deck?.grantedAt]);
  useEffect(() => {
    if (error?.code === "TRIAL_USED") markTrialUsed();
  }, [error?.code]);

  const slides: SlideData[] = deck?.slides ?? [];
  const missing = useMemo(() => slides.filter(slideNeedsVerse).length, [slides]);

  const setSlides = (next: SlideData[]) => {
    if (!deck) return;
    const title = next.find((sl) => sl.type === "title")?.content.title;
    persist({ ...deck, slides: next, title: title ?? deck.title });
  };

  const setTitle = (title: string) => {
    if (!deck) return;
    const next = (deck.slides ?? []).map((sl) => (sl.type === "title" ? { ...sl, content: { ...sl.content, title } } : sl));
    persist({ ...deck, title, slides: next });
  };

  // The signup offer: 25% off the first year for 24 hours after the free download unlocked.
  const offer = useMemo(() => getTrialOffer(deck?.grantedAt), [deck?.grantedAt]);

  const doExport = async (format: ExportFormat) => {
    if (!deck || !slides.length) return;
    setExporting(true);
    try {
      // ProPresenter slides use the no-quotation-marks verse layout.
      const outgoing =
        format === "probundle"
          ? slides.map((sl) => (sl.type === "scripture" ? { ...sl, content: { ...sl.content, scripture: stripQuotes(sl.content.scripture ?? "") } } : sl))
          : slides;
      const validation = validateSlidesForExport(outgoing);
      if (!validation.isValid) {
        toast.error("Cannot export", { description: validation.errors.join(" ") });
        return;
      }
      if (format === "pptx") await exportToPowerPoint(outgoing, deck.title);
      else if (format === "pdf") await exportToPdf(outgoing, deck.title);
      else await exportAsProBundle(outgoing, deck.title);
      persist({ ...deck, exported: true });
      toast.success(`Your ${EXPORT_LABELS[format]} file is downloading.`);
    } catch {
      toast.error(`We couldn't build the ${EXPORT_LABELS[format]} file. Please try again.`);
    } finally {
      setExporting(false);
    }
  };

  const sendEmail = async () => {
    if (!deck) return;
    setSending(true);
    setEmailError(null);
    const res = await trialRequestExport(deck.token, email, consent);
    setSending(false);
    if (isTrialFailure(res)) {
      setEmailError(res.error_message);
      return;
    }
    setEmailSent(true);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragCounter.current = 0;
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file && !busy) void startWithFile(file);
  };

  // ───── Upload screen ─────
  if (!deck) {
    return (
      <div className="min-h-screen bg-background">
        <div className="mx-auto max-w-2xl px-4 py-16">
          <h1 className="text-3xl font-bold tracking-tight">Turn your sermon manuscript into slides</h1>
          <p className="mt-3 text-muted-foreground">
            Drop in your Word or PDF manuscript and see your full slide deck in under a minute. No account needed.
          </p>

          {!busy && !error && hasUsedTrial() ? (
            <div className="mt-8 rounded-2xl border-2 border-primary/60 bg-primary/5 p-6">
              <h2 className="font-serif text-xl font-semibold">You've used your free deck</h2>
              <p className="mt-2 text-sm text-muted-foreground">
                The free trial includes one deck per person. Create an account to build as many sermons as you like, with unlimited users
                and campuses, saved decks, and PowerPoint, PDF and ProPresenter export.
              </p>
              <p className="mt-2 text-sm text-muted-foreground">
                {getTrialOffer()?.annualPrice ?? "$390"}/year, or {getTrialOffer()?.monthlyPrice ?? "$39"}/month if you prefer to pay monthly.
              </p>
              <Button asChild size="lg" className="mt-4"><Link to="/signup">Create an account</Link></Button>
            </div>
          ) : busy ? (
            <div className="mt-8 rounded-2xl border p-6">
              <QuickBuildProgressIndicator currentStep={step} />
            </div>
          ) : (
            <>
              <div
                onDragEnter={(e) => { e.preventDefault(); dragCounter.current += 1; setDragActive(true); }}
                onDragLeave={() => { dragCounter.current -= 1; if (dragCounter.current <= 0) setDragActive(false); }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={onDrop}
                onClick={() => inputRef.current?.click()}
                className={`mt-8 flex cursor-pointer flex-col items-center gap-3 rounded-2xl border-2 border-dashed p-12 text-center transition ${dragActive ? "border-primary bg-primary/5" : "border-muted-foreground/30"}`}
              >
                <UploadCloud className="h-10 w-10 text-muted-foreground" />
                <p className="font-medium">Drop your manuscript here, or click to choose a file</p>
                <p className="text-sm text-muted-foreground">Word (.docx) or PDF, up to 10 MB</p>
                <input
                  ref={inputRef}
                  type="file"
                  accept={ACCEPTED_EXTENSIONS.join(",")}
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) void startWithFile(file);
                  }}
                />
              </div>

              <p className="mt-4 text-xs text-muted-foreground">
                Verses you've written out in your manuscript are used exactly as written, in any translation. Only verses that are
                missing get looked up, and only free translations (KJV, WEB, ASV) can be looked up.
              </p>

              {needsBotCheck && <div className="mt-4"><TurnstileWidget onToken={setTurnstileToken} resetKey={turnstileReset} /></div>}
            </>
          )}

          {error && !busy && (
            <div className="mt-6 flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-5">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
              <div className="flex-1">
                <p className="text-sm text-amber-900">{error.message}</p>
                <div className="mt-3 flex gap-2">
                  <Button size="sm" variant="outline" onClick={reset}>Try again</Button>
                  {(error.code === "TRIAL_LIMIT" || error.code === "TRIAL_PAUSED" || error.code === "TRIAL_USED") && (
                    <Button size="sm" asChild><Link to="/signup">Create an account</Link></Button>
                  )}
                </div>
              </div>
            </div>
          )}

          <p className="mt-10 text-sm text-muted-foreground">
            Already have an account? <Link to="/login" className="underline">Log in</Link>
          </p>
        </div>
      </div>
    );
  }

  // ───── Review and edit screen ─────
  const sectionCount = (deck.formData?.points ?? []).length;
  const firstMissing = slides.findIndex(slideNeedsVerse);

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-6xl px-4 py-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-[16rem] flex-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-primary">Your deck is ready</p>
            <Input
              id="deck-title"
              aria-label="Sermon title"
              value={deck.title}
              onChange={(e) => setTitle(e.target.value)}
              className="mt-1 h-auto border-0 bg-transparent px-0 text-2xl font-bold shadow-none focus-visible:ring-0 sm:text-3xl"
            />
            <p className="text-sm text-muted-foreground">{slides.length} slides · {sectionCount} sections</p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="lg" onClick={() => { setPreviewIndex(selected); setPreviewOpen(true); }} disabled={!slides.length}>
              <Play className="mr-2 h-4 w-4" /> Preview
            </Button>
            {granted ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="lg" disabled={exporting}>
                    {exporting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
                    Download <ChevronDown className="ml-2 h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {(Object.keys(EXPORT_LABELS) as ExportFormat[]).map((f) => (
                    <DropdownMenuItem key={f} onSelect={() => void doExport(f)}>
                      {EXPORT_LABELS[f]}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Button size="lg" onClick={() => setEmailOpen(true)}>
                <Download className="mr-2 h-4 w-4" /> Download free slides
              </Button>
            )}
          </div>
        </div>

        {missing > 0 && (
          <div className="mt-5 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <p className="text-sm text-amber-900">
              {missing} verse{missing === 1 ? " wasn't" : "s weren't"} written out in your manuscript and
              {missing === 1 ? " isn't" : " aren't"} in a free translation, so {missing === 1 ? "it needs" : "they need"} to be pasted in.
              Slides marked with a warning show only the reference until then.{" "}
              {firstMissing >= 0 && (
                <button className="font-medium underline" onClick={() => setSelected(firstMissing)}>Go to the first one</button>
              )}{" "}
              <Link to="/signup" className="underline">Create an account</Link> to look up more translations.
            </p>
          </div>
        )}
        {granted && grantedEmail && (
          <div className="mt-5 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
            <CheckCircle2 className="h-4 w-4" /> Email confirmed. Your free download is unlocked: PowerPoint, PDF or ProPresenter.
          </div>
        )}

        <div className="mt-5">
          <TrialDeckEditor slides={slides} onChange={setSlides} selected={selected} onSelect={setSelected} />
        </div>

        {deck.exported && offer && (
          <div className="mx-auto mt-8 max-w-3xl rounded-2xl border-2 border-primary/60 bg-primary/5 p-6">
            <h2 className="font-serif text-xl font-semibold">Your slides took minutes. Keep going.</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Sermon Slide Pro gives your whole church unlimited users and campuses, saved decks, and Quick Build every week, with
              PowerPoint, PDF and ProPresenter export.
            </p>
            <p className="mt-4 text-sm">
              {offer.active ? (
                <>
                  <span className="font-semibold">25% off your first year:</span>{" "}
                  <span className="line-through text-muted-foreground">{offer.annualPrice}</span>{" "}
                  <span className="text-lg font-bold">{offer.firstYearPrice}</span>
                  <span className="text-muted-foreground"> for the first year, then {offer.annualPrice}/year. Offer ends in {offer.hoursLeft} hour{offer.hoursLeft === 1 ? "" : "s"}.</span>
                </>
              ) : (
                <>
                  <span className="text-lg font-bold">{offer.annualPrice}</span>
                  <span className="text-muted-foreground">/year. Annual is 2 months free.</span>
                </>
              )}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Prefer to pay monthly? Monthly billing is also available at {offer.monthlyPrice}/month
              {offer.active ? " (the 25% offer applies to the annual plan)" : ""}.
            </p>
            <Button asChild size="lg" className="mt-4">
              <Link to={`/signup?priceId=${encodeURIComponent(offer.annualPriceId)}`}>
                {offer.active ? "Claim 25% off and create my account" : "Create my account"}
              </Link>
            </Button>
          </div>
        )}

        <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t pt-6 text-sm text-muted-foreground">
          <button
            className="underline"
            onClick={() => {
              if (window.confirm("Start over with a new manuscript? Your current deck will be removed from this browser.")) {
                clearTrial();
                setDeck(null);
                setGranted(false);
                setEmailSent(false);
                reset();
              }
            }}
          >
            Start over
          </button>
          <span>
            Want more? <Link to="/signup" className="underline">Create an account</Link> to build unlimited sermons and keep them saved.
          </span>
        </div>
      </div>

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent
          className="max-w-6xl gap-0 border-0 bg-black p-0"
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === " ") setPreviewIndex((i) => Math.min(slides.length - 1, i + 1));
            if (e.key === "ArrowLeft") setPreviewIndex((i) => Math.max(0, i - 1));
          }}
        >
          <DialogHeader className="sr-only">
            <DialogTitle>Slide preview</DialogTitle>
            <DialogDescription>Use the arrow keys or click to move between slides.</DialogDescription>
          </DialogHeader>
          {slides[previewIndex] && (
            <button
              type="button"
              className="block w-full cursor-pointer text-left"
              onClick={() => setPreviewIndex((i) => (i >= slides.length - 1 ? 0 : i + 1))}
              aria-label="Next slide"
            >
              <SlideCanvas slide={slides[previewIndex]} />
            </button>
          )}
          <p className="py-2 text-center text-xs text-white/70">{previewIndex + 1} of {slides.length} · arrow keys or click to advance</p>
        </DialogContent>
      </Dialog>

      <Dialog open={emailOpen && !granted} onOpenChange={setEmailOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Where should we send your download link?</DialogTitle>
            <DialogDescription>
              Confirm your email to unlock your free download in PowerPoint, PDF or ProPresenter. Your deck stays right here while you check your inbox.
            </DialogDescription>
          </DialogHeader>
          {emailSent ? (
            <div className="space-y-3 text-sm">
              <p className="flex items-center gap-2 font-medium"><Mail className="h-4 w-4" /> Check your inbox</p>
              <p className="text-muted-foreground">
                We sent a confirmation link to {email}. Click it, and this page unlocks your download automatically. Check spam if you
                don't see it within a minute.
              </p>
              <Button variant="outline" size="sm" onClick={() => { setEmailSent(false); }}>Use a different email</Button>
            </div>
          ) : (
            <form
              className="space-y-4"
              onSubmit={(e) => { e.preventDefault(); void sendEmail(); }}
            >
              <Input type="email" required autoFocus placeholder="you@church.org" value={email} onChange={(e) => setEmail(e.target.value)} />
              <div className="flex items-start gap-2">
                <Checkbox id="consent" checked={consent} onCheckedChange={(v) => setConsent(v === true)} />
                <Label htmlFor="consent" className="text-sm font-normal leading-snug">
                  Send me occasional tips and product news. Optional; you can unsubscribe any time.
                </Label>
              </div>
              {emailError && <p className="text-sm text-destructive">{emailError}</p>}
              <Button type="submit" className="w-full" disabled={sending || !email.trim()}>
                {sending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Send my link
              </Button>
              <p className="text-xs text-muted-foreground">
                One free download per email address, in any of the three formats. By continuing you agree to our{" "}
                <Link to="/terms-and-conditions" className="underline">Terms</Link> and{" "}
                <Link to="/privacy-policy" className="underline">Privacy Policy</Link>.
              </p>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Try;
