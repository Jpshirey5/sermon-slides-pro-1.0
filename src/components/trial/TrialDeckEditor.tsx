// The trial's finished-deck view: a thumbnail rail, a large editable slide, and a style bar,
// laid out like the editor inside the platform. Style changes (font, text color, background)
// apply to the whole deck; text can be edited on each slide; slides can be removed.

import { useEffect, useState } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, Palette, Trash2, Type, Image as ImageIcon, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { gradientPresets } from "@/components/BackgroundPicker";
import { SlideCanvas, slideNeedsVerse } from "@/components/trial/SlideCanvas";
import type { SlideData } from "@/lib/export-pptx";
import { cn } from "@/lib/utils";

const FONTS = ["Georgia", "Arial", "Arial Black", "Calibri", "Cambria", "Garamond", "Palatino Linotype", "Segoe UI", "Times New Roman", "Trebuchet MS", "Verdana"];
const TEXT_COLORS = ["#FFFFFF", "#F5E6C8", "#FFD966", "#BFE3FF", "#111111"];

interface Props {
  slides: SlideData[];
  onChange: (slides: SlideData[]) => void;
  selected: number;
  onSelect: (index: number) => void;
}

export function TrialDeckEditor({ slides, onChange, selected, onSelect }: Props) {
  const [bgOpen, setBgOpen] = useState(false);
  const index = Math.min(selected, Math.max(0, slides.length - 1));
  const slide = slides[index];

  useEffect(() => {
    if (selected !== index) onSelect(index);
  }, [selected, index, onSelect]);

  if (!slide) return null;

  const restyle = (patch: Partial<SlideData>) => onChange(slides.map((s) => ({ ...s, ...patch })));

  const editField = (field: "title" | "subtitle" | "scripture" | "reference", value: string) => {
    onChange(
      slides.map((s, i) => {
        if (i !== index) return s;
        const content = { ...s.content, [field]: value };
        // Words typed or pasted here are the church's own, so they may go into the export.
        if (field === "scripture") content.scriptureSource = "church";
        return { ...s, content };
      }),
    );
  };

  const remove = () => {
    if (slides.length <= 1) return;
    onChange(slides.filter((_, i) => i !== index));
    onSelect(Math.max(0, index - 1));
  };

  return (
    <div className="overflow-hidden rounded-2xl border bg-card shadow-sm">
      <div className="grid lg:grid-cols-[200px_1fr]">
        {/* Slide rail */}
        <div className="max-h-[22rem] overflow-y-auto border-b bg-muted/40 p-3 lg:max-h-[34rem] lg:border-b-0 lg:border-r">
          <div className="flex gap-3 overflow-x-auto lg:flex-col lg:overflow-x-visible">
            {slides.map((s, i) => (
              <button
                key={s.id}
                type="button"
                onClick={() => onSelect(i)}
                aria-label={`Slide ${i + 1}`}
                className={cn(
                  "group relative w-40 shrink-0 overflow-hidden rounded-lg border-2 text-left transition lg:w-full",
                  i === index ? "border-primary shadow-md" : "border-transparent hover:border-muted-foreground/40",
                )}
              >
                <SlideCanvas slide={s} className="pointer-events-none" />
                <span className="absolute left-1.5 top-1.5 rounded bg-black/60 px-1.5 text-[10px] font-medium text-white">{i + 1}</span>
                {slideNeedsVerse(s) && (
                  <span className="absolute right-1.5 top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-amber-400 text-amber-950" title="Verse needed">
                    <AlertTriangle className="h-2.5 w-2.5" />
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* Main preview */}
        <div className="flex min-w-0 flex-col">
          <div className="flex flex-1 items-center justify-center bg-muted/20 p-4 sm:p-8">
            <div className="w-full max-w-3xl">
              <SlideCanvas slide={slide} editable onContentChange={editField} className="rounded-xl shadow-lg ring-1 ring-black/10" />
              {slideNeedsVerse(slide) && (
                <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  Paste this verse from your Bible into the slide above. Until then your download shows the reference only.
                </p>
              )}
              <p className="mt-3 text-center text-xs text-muted-foreground">Click any text on the slide to edit it.</p>
            </div>
          </div>

          {/* Style bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-card px-4 py-3">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-1.5">
                <Type className="h-4 w-4 text-muted-foreground" />
                <Select value={slide.fontFamily} onValueChange={(fontFamily) => restyle({ fontFamily })}>
                  <SelectTrigger className="h-8 w-40 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {FONTS.map((f) => (
                      <SelectItem key={f} value={f} className="text-xs" style={{ fontFamily: f }}>{f}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex items-center gap-1.5">
                <Palette className="h-4 w-4 text-muted-foreground" />
                {TEXT_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={`Text color ${color}`}
                    onClick={() => restyle({ textColor: color })}
                    className={cn("flex h-6 w-6 items-center justify-center rounded-full border", slide.textColor.toLowerCase() === color.toLowerCase() ? "ring-2 ring-primary ring-offset-1" : "")}
                    style={{ background: color }}
                  >
                    {slide.textColor.toLowerCase() === color.toLowerCase() && <Check className={cn("h-3 w-3", color === "#111111" ? "text-white" : "text-black")} />}
                  </button>
                ))}
              </div>

              <Popover open={bgOpen} onOpenChange={setBgOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="h-8">
                    <ImageIcon className="mr-1.5 h-4 w-4" /> Background
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-72" align="start">
                  <p className="mb-2 text-xs font-medium text-muted-foreground">Applies to every slide</p>
                  <div className="grid grid-cols-4 gap-2">
                    {gradientPresets.map((g) => (
                      <button
                        key={g.name}
                        type="button"
                        title={g.name}
                        aria-label={`${g.name} background`}
                        onClick={() => { restyle({ background: g.value }); setBgOpen(false); }}
                        className={cn("aspect-video rounded-md border", slide.background === g.value ? "ring-2 ring-primary ring-offset-1" : "")}
                        style={{ background: g.value }}
                      />
                    ))}
                  </div>
                  <p className="mt-3 text-xs text-muted-foreground">Church photos, logos and custom backgrounds are available with an account.</p>
                </PopoverContent>
              </Popover>
            </div>

            <div className="flex items-center gap-1">
              <Button variant="ghost" size="icon" aria-label="Previous slide" disabled={index === 0} onClick={() => onSelect(index - 1)}>
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="min-w-[4.5rem] text-center text-sm text-muted-foreground">{index + 1} of {slides.length}</span>
              <Button variant="ghost" size="icon" aria-label="Next slide" disabled={index === slides.length - 1} onClick={() => onSelect(index + 1)}>
                <ChevronRight className="h-4 w-4" />
              </Button>
              <Button variant="ghost" size="icon" aria-label="Remove this slide" disabled={slides.length <= 1} onClick={remove}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
