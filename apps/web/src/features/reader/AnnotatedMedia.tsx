import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";
import { useHighlightedLines } from "./deliverable-data";
import { mediaSize, noteMediaSize } from "./media-size";

export type MediaAnnotation = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  tone: "ng" | "ok" | "change";
};

export type MediaCrop = {
  x: number;
  y: number;
  w: number;
  h: number;
};

/**
 * Single authoritative overlay for percentage-positioned NG/OK/change callout boxes and labels,
 * shared by inline deliverable previews (AnnotatedImage) and the fullscreen slider (ImageSliderDialog).
 */
export function ImageAnnotationsOverlay({
  natural,
  annotations,
}: {
  natural: { w: number; h: number } | null;
  annotations: readonly MediaAnnotation[];
}) {
  const boxes = useMemo(() => {
    if (!natural || natural.w <= 0 || natural.h <= 0 || annotations.length === 0) return [];
    return annotations
      .filter(a => a.w > 0 && a.h > 0)
      .map(a => {
        const left = Math.max(0, Math.min(100, (a.x / natural.w) * 100));
        const top = Math.max(0, Math.min(100, (a.y / natural.h) * 100));
        const width = Math.max(1, Math.min(100 - left, (a.w / natural.w) * 100));
        const height = Math.max(1, Math.min(100 - top, (a.h / natural.h) * 100));
        // Prefer placing the pill below the box whenever room exists below so it clears preceding rows; otherwise above.
        const roomBelow = 100 - (top + height);
        const labelBelow = roomBelow >= 14;
        const center = left + width / 2;
        const alignRight = center > 56;
        return { ...a, left, top, width, height, labelBelow, alignRight };
      });
  }, [annotations, natural]);

  if (boxes.length === 0) return null;

  return (
    <>
      {boxes.map(box => (
        <div
          key={box.id}
          data-annotation={box.tone}
          style={{
            left: `${box.left}%`,
            top: `${box.top}%`,
            width: `${box.width}%`,
            height: `${box.height}%`,
          }}
          className={cn(
            "pointer-events-none absolute rounded-mark border-2 outline outline-1 outline-(--sheet)",
            box.tone === "ng"
              ? "border-(--sent-back) bg-verdict-ng-wash"
              : box.tone === "ok"
                ? "border-done bg-verdict-ok-wash"
                : "border-accent bg-transparent",
          )}
        >
          {box.label && (
            // Not a Tag: it is part of the frame drawn on the picture (its corner, its ring), and also names a change.
            <span
              data-annotation-label={box.tone}
              className={cn(
                "absolute z-1 w-max max-w-44 truncate rounded-mark font-medium outline outline-1 outline-(--sheet)",
                box.tone === "change" ? "px-1.5 py-0.5 text-micro" : "px-2 py-0.5 text-xs font-semibold",
                box.tone === "ng"
                  ? "bg-(--sent-back) text-on-status"
                  : box.tone === "ok"
                    ? "bg-done text-on-status"
                    : "bg-accent text-on-accent",
                box.labelBelow ? "top-full mt-1" : "bottom-full mb-1",
                box.alignRight ? "right-0" : "left-0",
              )}
            >
              {box.label}
            </span>
          )}
        </div>
      ))}
    </>
  );
}

/**
 * Single authoritative preview for deliverable and check images:
 * - Renders percentage-positioned NG/OK/change callout frames from stored area_x/y/w/h coordinates.
 * - Optionally crops to a stored region at rest (for focused comparison of a base version).
 * - Opens in the common ImageSliderDialog when pressed (`onOpen`), keeping one unified viewer across the app.
 */
export function AnnotatedImage({
  src,
  alt,
  annotations = [],
  crop = null,
  onOpen,
  triggerProps,
  heightClass = "[--picture-h:28rem]",
  fillFrame = false,
  vector = false,
}: {
  src: string;
  alt: string;
  annotations?: readonly MediaAnnotation[];
  crop?: MediaCrop | null;
  onOpen?: (from: HTMLElement | null) => void;
  triggerProps?: Record<string, string | undefined>;
  /** Sets `--picture-h`, the height the picture is kept within. */
  heightClass?: string;
  /** Fills a fixed-height parent frame and centers the image vertically so sibling controls never shift. */
  fillFrame?: boolean;
  /** An SVG, which may state no size of its own. */
  vector?: boolean;
}) {
  const { t } = useTranslation("reader");
  const imgRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [cropDrawn, setCropDrawn] = useState(false);
  const [failed, setFailed] = useState(false);

  const showCropped = !!crop;

  // Before paint, so a picture the browser already holds never shows the room kept for one still on its way.
  useLayoutEffect(() => {
    const img = imgRef.current;
    setFailed(false);
    setNatural(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0
      ? { w: img.naturalWidth, h: img.naturalHeight } : null);
  }, [src]);

  // Draw the matching region of the base image onto a canvas so focused comparison stays readable on narrow screens.
  const cropX = crop?.x;
  const cropY = crop?.y;
  const cropW = crop?.w;
  const cropH = crop?.h;
  const naturalW = natural?.w;
  const naturalH = natural?.h;
  useLayoutEffect(() => {
    if (
      !showCropped ||
      cropX == null ||
      cropY == null ||
      cropW == null ||
      cropH == null ||
      !naturalW ||
      !naturalH ||
      !imgRef.current ||
      !canvasRef.current
    ) {
      setCropDrawn(false);
      return;
    }
    const img = imgRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      setCropDrawn(false);
      return;
    }
    const sx = Math.max(0, Math.min(naturalW - 1, Math.round(cropX)));
    const sy = Math.max(0, Math.min(naturalH - 1, Math.round(cropY)));
    const sw = Math.max(1, Math.min(naturalW - sx, Math.round(cropW)));
    const sh = Math.max(1, Math.min(naturalH - sy, Math.round(cropH)));
    canvas.width = sw;
    canvas.height = sh;
    ctx.clearRect(0, 0, sw, sh);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    setCropDrawn(true);
  }, [showCropped, cropX, cropY, cropW, cropH, naturalW, naturalH]);

  // The room of a picture still on its way: its own size where that is known, else a common one.
  const room = natural ? undefined : crop ?? mediaSize(src);
  const size = natural ?? room;
  // CSS fits an SVG that states no size within 300 by 150, so it measures one of the two. It has no width for this
  // frame to close round, and takes the room there is; so does one that states that very size, as sharp as before.
  const unsized = vector && !showCropped && size && (size.w === 300 || size.h === 150);
  const roomy = unsized ? { aspectRatio: size.w / size.h, width: `calc(var(--picture-h) * ${size.w / size.h})` } : undefined;
  const pictureShape = showCropped && crop
    ? (crop.w > crop.h ? "wide" : "tall")
    : natural
      ? (natural.w > natural.h ? "wide" : "tall")
      : undefined;

  if (failed) {
    return (
      <ReadFailure
        what={t("image.unavailable", { name: alt })}
        retry={() => setFailed(false)}
        className="rounded-box border border-line bg-well p-3"
      />
    );
  }

  const media = (
    <>
      {showCropped && (
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={alt}
          className={cn(
            "max-h-(--picture-h) max-w-full rounded-control object-contain",
            cropDrawn ? "block" : "hidden",
          )}
        />
      )}
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        width={room?.w}
        height={room?.h}
        style={roomy}
        onLoad={event => {
          const target = event.currentTarget;
          if (target.naturalWidth > 0 && target.naturalHeight > 0) {
            noteMediaSize(src, target.naturalWidth, target.naturalHeight);
            setNatural({ w: target.naturalWidth, h: target.naturalHeight });
          }
        }}
        onError={() => setFailed(true)}
        className={cn(
          "max-h-(--picture-h) max-w-full rounded-control object-contain",
          showCropped && cropDrawn ? "hidden" : "block",
        )}
      />
    </>
  );

  return (
    <div
      data-inline-image-frame=""
      data-picture={pictureShape}
      data-cropped-region={showCropped && crop ? `${crop.x},${crop.y},${crop.w},${crop.h}` : undefined}
      className={cn(
        "relative flex w-full justify-center overflow-hidden rounded-box border border-transparent bg-well p-2 narrow:p-1",
        heightClass,
        fillFrame
          ? "h-full items-center"
          : !natural && !room && "min-h-72",
      )}
    >
      <div className={cn("inline-flex max-w-full justify-center", fillFrame && "max-h-full items-center")}>
        <div className="relative inline-block max-w-full align-top">
          {onOpen ? (
            <button
              type="button"
              data-deliverable-image-trigger=""
              aria-label={alt}
              {...triggerProps}
              className="block max-w-full cursor-zoom-in p-0 text-left focus-inset"
              onClick={event => onOpen(event.currentTarget)}
            >
              {media}
            </button>
          ) : (
            media
          )}

          {!showCropped && (
            <ImageAnnotationsOverlay natural={natural} annotations={annotations} />
          )}
        </div>
      </div>
    </div>
  );
}

export type ProseLine =
  | { kind: "blank" }
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "bullet"; text: string }
  | { kind: "paragraph"; text: string };

/** Parses a single Markdown/prose line into human-readable form without raw syntax markers. */
export function parseProseLine(raw: string): ProseLine {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "blank" };
  const heading = trimmed.match(/^(#{1,3})\s+(.+)$/);
  if (heading) {
    return { kind: "heading", level: heading[1]!.length as 1 | 2 | 3, text: heading[2]!.trim() };
  }
  const bullet = trimmed.match(/^[-*•]\s+(.+)$/);
  if (bullet) {
    return { kind: "bullet", text: bullet[1]!.trim() };
  }
  return { kind: "paragraph", text: trimmed };
}

/** Shared human-readable rendering of one parsed prose line, used by AnnotatedDocument. */
export function ProseLineView({ parsed }: { parsed: Exclude<ProseLine, { kind: "blank" }> }) {
  if (parsed.kind === "heading") {
    return (
      <span
        className={cn(
          "block font-semibold",
          parsed.level === 1 ? "text-base" : parsed.level === 2 ? "mt-1 text-sm" : "text-sm text-soft",
          "text-ink",
        )}
      >
        {parsed.text}
      </span>
    );
  }
  if (parsed.kind === "bullet") {
    return (
      <span className="flex items-start gap-2">
        <span aria-hidden="true" className="select-none text-muted">•</span>
        <span className="min-w-0 flex-1 wrap-anywhere">
          {parsed.text}
        </span>
      </span>
    );
  }
  return (
    <span className="block wrap-anywhere">
      {parsed.text}
    </span>
  );
}

/**
 * Renders a prose/Markdown deliverable as readable document copy (no raw syntax, no line numbers,
 * no internal filename header) while highlighting offending lines directly inline.
 */
export function AnnotatedDocument({
  url,
  excerptUrl,
  label,
  tone,
  embedded = false,
}: {
  url: string;
  excerptUrl?: string | null;
  label?: string;
  tone?: "ng" | "ok";
  embedded?: boolean;
}) {
  const { contentQuery, lines, highlightSet } = useHighlightedLines(url, excerptUrl);

  if (contentQuery.isPending) return <RegionSkeleton shape="text" />;
  if (!lines) return null;

  return (
    <div
      data-annotated-document=""
      className={cn(
        "flex flex-col gap-1 font-sans text-ink",
        embedded && "max-h-[min(70vh,32rem)] overflow-auto",
      )}
    >
      {lines.map((raw, idx) => {
        const parsed = parseProseLine(raw);
        if (parsed.kind === "blank") return <div key={idx} className="h-1.5" aria-hidden="true" />;
        const hit = tone && highlightSet.has(idx);

        return (
          <div
            key={idx}
            data-annotated-line={hit ? tone : undefined}
            className={cn(
              "flex flex-wrap items-start justify-between gap-x-2 gap-y-1 rounded-r-control px-2 py-1",
              hit
                ? tone === "ng"
                  ? "border-l-2 border-(--sent-back) bg-verdict-ng-wash text-ink"
                  : "border-l-2 border-done bg-verdict-ok-wash text-ink"
                : "border-l-2 border-transparent text-ink",
            )}
          >
            <div className="min-w-0 flex-1 basis-40">
              <ProseLineView parsed={parsed} />
            </div>
            {hit && label && (
              <Tag tone={tone} className="max-w-full self-center wrap-anywhere whitespace-normal">{label}</Tag>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Renders a code/technical text deliverable with offending lines highlighted for NG verdicts
 * (or resolved lines highlighted in green for OK verdicts).
 */
export function AnnotatedText({
  url,
  fileName,
  excerptUrl,
  label,
  tone,
}: {
  url: string;
  fileName: string;
  excerptUrl?: string | null;
  label?: string;
  tone: "ng" | "ok";
}) {
  const { contentQuery, lines, highlightSet } = useHighlightedLines(url, excerptUrl);

  if (contentQuery.isPending) return <RegionSkeleton shape="text" />;
  if (!lines) return null;

  const firstHighlighted = highlightSet.size > 0 ? Math.min(...highlightSet) : -1;

  return (
    <div className="overflow-hidden rounded-box border border-line bg-surface">
      <div className="flex items-center justify-between gap-2 border-b border-line bg-well px-3 py-2 text-xs">
        <span className="truncate font-mono text-muted">{fileName}</span>
        {label && (
          <Tag tone={tone}>{label}</Tag>
        )}
      </div>
      <div className="max-h-96 overflow-auto py-2 font-mono text-xs">
        {lines.map((line, idx) => {
          const hit = highlightSet.has(idx);
          return (
            <div
              key={idx}
              data-annotated-line={hit ? tone : undefined}
              className={cn(
                "flex gap-3 px-3 py-0.5",
                hit && (tone === "ng"
                  ? "border-l-2 border-(--sent-back) bg-verdict-ng-wash text-ink"
                  : "border-l-2 border-done bg-verdict-ok-wash text-ink"),
                !hit && "border-l-2 border-transparent text-soft",
                idx === firstHighlighted && "font-medium",
              )}
            >
              <span className="w-6 shrink-0 select-none text-right tabular-nums text-muted">{idx + 1}</span>
              <span className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">{line || " "}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
