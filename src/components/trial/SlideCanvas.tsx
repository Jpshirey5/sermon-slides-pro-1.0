// Renders one slide the way it will look in the finished deck. The slide is laid out on a fixed
// 1280x720 canvas and scaled to whatever width it is given, so thumbnails, the main preview and
// full-screen preview all look the same. When `editable`, the text can be typed into directly.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { SlideData } from "@/lib/export-pptx";
import { needsChurchScripture } from "@/lib/scripture-rights";
import { cn } from "@/lib/utils";

const W = 1280;
const H = 720;

type Field = "title" | "subtitle" | "scripture" | "reference";

function AutoText({
  value,
  onChange,
  placeholder,
  style,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  style: CSSProperties;
  className?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, [value, style.fontSize]);
  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        "w-full resize-none overflow-hidden rounded-lg border-0 bg-transparent p-2 text-center outline-none placeholder:opacity-50 focus:ring-4 focus:ring-white/40",
        className,
      )}
      style={style}
    />
  );
}

/** Verse text shrinks as it gets longer so a full passage still fits on the slide. */
const scriptureSize = (text: string) => {
  const n = text.length;
  return n > 520 ? 34 : n > 380 ? 40 : n > 240 ? 46 : n > 120 ? 54 : 62;
};

interface Props {
  slide: SlideData;
  editable?: boolean;
  onContentChange?: (field: Field, value: string) => void;
  className?: string;
}

export function SlideCanvas({ slide, editable = false, onContentChange, className }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.3);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const update = () => setScale(el.clientWidth / W);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const bg = slide.background === "transparent" ? "#1f2937" : slide.background;
  const spacing = slide.lineSpacing || 1.4;
  const base: CSSProperties = { fontFamily: slide.fontFamily, color: slide.textColor, lineHeight: spacing };
  const set = (f: Field) => (v: string) => onContentChange?.(f, v);

  const text = (field: Field, value: string, style: CSSProperties, placeholder: string) =>
    editable ? (
      <AutoText value={value} onChange={set(field)} placeholder={placeholder} style={{ ...base, ...style }} />
    ) : value ? (
      <div style={{ ...base, ...style, whiteSpace: "pre-wrap" }}>{value}</div>
    ) : null;

  const c = slide.content;
  const scripture = c.scripture ?? "";

  return (
    <div ref={wrap} className={cn("relative aspect-video w-full overflow-hidden", className)}>
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: W,
          height: H,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
          background: bg,
        }}
      >
        <div className="flex h-full w-full flex-col items-center justify-center text-center" style={{ padding: "64px 96px", gap: 20 }}>
          {slide.type === "title" && (
            <>
              {text("title", c.title ?? "", { fontSize: 88, fontWeight: 700 }, "Sermon title")}
              {text("subtitle", c.subtitle ?? "", { fontSize: 38, opacity: 0.8 }, "Date or series")}
            </>
          )}
          {slide.type === "point" && (
            <>
              {text("title", c.title ?? "", { fontSize: 78, fontWeight: 700 }, "Point")}
              {text("subtitle", c.subtitle ?? "", { fontSize: 38, opacity: 0.8 }, "Optional subtitle")}
            </>
          )}
          {slide.type === "scripture" && (
            <>
              {editable || scripture
                ? text(
                    "scripture",
                    scripture,
                    { fontSize: scriptureSize(scripture), fontStyle: "italic" },
                    "Paste the verse from your Bible here",
                  )
                : (
                    <div style={{ ...base, fontSize: 40, opacity: 0.55, fontStyle: "italic" }}>Verse needed</div>
                  )}
              {text("reference", c.reference ?? "", { fontSize: 32, opacity: 0.75 }, "Reference")}
            </>
          )}
          {slide.type === "blank" && null}
        </div>
      </div>
    </div>
  );
}

export const slideNeedsVerse = (slide: SlideData) => needsChurchScripture(slide);
