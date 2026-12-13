import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { useWorkspaceInfo } from "@/data/queries";
import { api, FILE_READ_BYTES } from "@/data/resources";
import { decodeText } from "@/domain/text-bytes";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { cn } from "@/lib/utils";

export type MediaAnnotation = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  tone: "ng" | "ok";
};

/**
 * Single authoritative viewer for deliverable and check images:
 * - Renders percentage-positioned NG/OK callout frames from stored area_x/y/w/h coordinates.
 * - Enlarges inline inside the page layout (no modal/scrim/portal) while preserving every
 *   annotation frame and label, and never displays internal part filenames.
 */
export function AnnotatedImage({
  src,
  alt,
  annotations = [],
  expanded: controlledExpanded,
  onExpandedChange,
  maxHeightClass = "max-h-[28rem]",
  compact = false,
}: {
  src: string;
  alt: string;
  annotations?: readonly MediaAnnotation[];
  expanded?: boolean;
  onExpandedChange?: (next: boolean) => void;
  maxHeightClass?: string;
  compact?: boolean;
}) {
  const { t } = useTranslation("reader");
  const imgRef = useRef<HTMLImageElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [localExpanded, setLocalExpanded] = useState(false);

  const isExpanded = controlledExpanded ?? localExpanded;
  const setExpanded = (next: boolean) => {
    if (onExpandedChange) onExpandedChange(next);
    else setLocalExpanded(next);
  };

  useEffect(() => {
    setLocalExpanded(false);
  }, [src]);

  useEscapeLayer(isExpanded, ESCAPE_LAYER.image, () => {
    setExpanded(false);
    return true;
  });

  useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNatural({ w: img.naturalWidth, h: img.naturalHeight });
    }
  }, [src]);

  const boxes = useMemo(() => {
    if (!natural || natural.w <= 0 || natural.h <= 0) return [];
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

  const [expandedWidthPx, setExpandedWidthPx] = useState<number | undefined>(undefined);

  // Measure the available frame width when expanded so inline zoom stays crisp (~1.75x, capped at 900px)
  // even for 2x-DPR screenshots.
  useEffect(() => {
    if (!isExpanded || !scrollRef.current || !natural) {
      setExpandedWidthPx(undefined);
      return;
    }
    const container = scrollRef.current;
    setExpandedWidthPx(Math.round(Math.min(Math.max(container.clientWidth * 1.75, 560), 900)));
  }, [isExpanded, natural]);

  // Once the expanded width has committed to the DOM, center the primary annotation box + label in view.
  useEffect(() => {
    if (!isExpanded || !expandedWidthPx || !scrollRef.current || !natural || boxes.length === 0) return;
    const container = scrollRef.current;
    const focusBox = boxes[0]!;
    const targetH = expandedWidthPx * (natural.h / natural.w);
    const pad = 12;
    const centerX = pad + ((focusBox.left + focusBox.width / 2) / 100) * expandedWidthPx;
    const centerY = pad + ((focusBox.top + focusBox.height / 2) / 100) * targetH + (focusBox.labelBelow ? 14 : -14);
    container.scrollTo({
      left: Math.max(0, centerX - container.clientWidth / 2),
      top: Math.max(0, centerY - container.clientHeight / 2),
    });
  }, [isExpanded, expandedWidthPx, natural, boxes]);

  return (
    <div
      data-inline-image-frame=""
      data-expanded={isExpanded || undefined}
      className={cn(
        "relative w-full rounded-md border transition-colors",
        isExpanded
          ? "border-ink/40 bg-bg"
          : "flex justify-center overflow-hidden border-rule bg-bg/60 p-2",
      )}
    >
      {isExpanded && (
        <button
          type="button"
          data-inline-image-close=""
          aria-label={t("imageSlider.closeImage")}
          onClick={() => setExpanded(false)}
          className="absolute top-2 right-2 z-2 inline-flex size-8 cursor-pointer items-center justify-center rounded-sm border border-rule bg-lit/95 text-ink shadow-xs transition-colors hover:border-ink hover:bg-hover narrow:size-11"
        >
          <Icon name="close" className="size-4" />
        </button>
      )}

      <div
        ref={scrollRef}
        className={cn(
          isExpanded
            ? "max-h-[70vh] w-full overflow-auto p-3 narrow:max-h-[38vh]"
            : "inline-flex max-w-full justify-center",
        )}
      >
        <div
          className={cn(
            "relative inline-block align-top",
            !isExpanded && "max-w-full",
          )}
          style={isExpanded && expandedWidthPx ? { width: `${expandedWidthPx}px` } : undefined}
        >
          <button
            type="button"
            data-inline-image-toggle=""
            aria-expanded={isExpanded}
            aria-label={alt}
            className={cn(
              "block p-0 text-left",
              isExpanded ? "w-full cursor-zoom-out" : "max-w-full cursor-zoom-in",
            )}
            onClick={() => setExpanded(!isExpanded)}
          >
            <img
              ref={imgRef}
              src={src}
              alt={alt}
              onLoad={event => {
                const target = event.currentTarget;
                if (target.naturalWidth > 0 && target.naturalHeight > 0) {
                  setNatural({ w: target.naturalWidth, h: target.naturalHeight });
                }
              }}
              className={cn(
                "block rounded-[3px] object-contain",
                isExpanded ? "h-auto w-full max-w-none" : cn("max-w-full", maxHeightClass),
              )}
            />
          </button>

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
                "pointer-events-none absolute rounded-[3px] border-2",
                box.tone === "ng"
                  ? "border-(--sent-back) bg-(--sent-back)/10 shadow-[0_0_0_1px_rgba(255,255,255,0.9)]"
                  : "border-done bg-done/10 shadow-[0_0_0_1px_rgba(255,255,255,0.9)]",
              )}
            >
              {box.label && (
                <span
                  data-annotation-label={box.tone}
                  className={cn(
                    "absolute z-1 w-max max-w-44 truncate rounded-sm font-semibold leading-tight text-lit shadow-sm",
                    compact && !isExpanded ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-[11px]",
                    box.tone === "ng" ? "bg-(--sent-back)" : "bg-done",
                    box.labelBelow ? "top-full mt-1.5" : "bottom-full mb-1.5",
                    box.alignRight ? "right-0" : "left-0",
                  )}
                >
                  {box.label}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Loads non-empty lines from a text evidence excerpt URL for highlighting offending text lines.
 */
export function useEvidenceNeedles(excerptUrl?: string | null): readonly string[] {
  const root = useWorkspaceInfo(info => info.root);
  const excerptQuery = useQuery({
    queryKey: ["deliverable-content", root, excerptUrl ?? ""],
    enabled: !!root && !!excerptUrl,
    staleTime: Infinity,
    queryFn: ({ signal }) => api.requestBytes(excerptUrl!, FILE_READ_BYTES, signal),
  });

  return useMemo(() => {
    if (!excerptQuery.data) return EMPTY_NEEDLES;
    const raw = decodeText(excerptQuery.data)?.trim();
    if (!raw) return EMPTY_NEEDLES;
    return raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  }, [excerptQuery.data]);
}

const EMPTY_NEEDLES: readonly string[] = [];

export function lineMatchesEvidence(line: string, needles: readonly string[]): boolean {
  const candidate = line.trim();
  if (!candidate || needles.length === 0) return false;
  return needles.some(needle => candidate.includes(needle) || needle.includes(candidate));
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

/**
 * Renders a prose/Markdown deliverable as readable document copy (no raw syntax, no line numbers,
 * no internal filename header) while highlighting offending lines directly inline.
 */
export function AnnotatedDocument({
  url,
  excerptUrl,
  label,
  tone,
}: {
  url: string;
  excerptUrl?: string | null;
  label?: string;
  tone: "ng" | "ok";
}) {
  const root = useWorkspaceInfo(info => info.root);
  const contentQuery = useQuery({
    queryKey: ["deliverable-content", root, url],
    enabled: !!root,
    staleTime: Infinity,
    queryFn: ({ signal }) => api.requestBytes(url, FILE_READ_BYTES, signal),
  });
  const needles = useEvidenceNeedles(excerptUrl);

  const lines = useMemo(() => {
    const raw = contentQuery.data ? decodeText(contentQuery.data) : null;
    if (raw === null) return null;
    return raw.split(/\r?\n/);
  }, [contentQuery.data]);

  const highlightSet = useMemo(() => {
    const set = new Set<number>();
    if (!lines || needles.length === 0) return set;
    for (let i = 0; i < lines.length; i++) {
      if (lineMatchesEvidence(lines[i]!, needles)) set.add(i);
    }
    return set;
  }, [lines, needles]);

  if (contentQuery.isPending) return <div className="py-4 text-sm text-muted">…</div>;
  if (!lines) return null;

  return (
    <div
      data-annotated-document=""
      className="flex flex-col gap-1 rounded-md border border-rule bg-lit px-4 py-3.5 font-sans text-sm leading-relaxed text-ink"
    >
      {lines.map((raw, idx) => {
        const parsed = parseProseLine(raw);
        if (parsed.kind === "blank") return <div key={idx} className="h-1.5" aria-hidden="true" />;
        const hit = highlightSet.has(idx);
        const body =
          parsed.kind === "heading" ? (
            <span
              className={cn(
                "block font-semibold text-ink",
                parsed.level === 1 ? "text-base" : parsed.level === 2 ? "mt-1 text-sm" : "text-sm text-soft",
              )}
            >
              {parsed.text}
            </span>
          ) : parsed.kind === "bullet" ? (
            <span className="flex items-start gap-2">
              <span aria-hidden="true" className="select-none text-muted">・</span>
              <span className="min-w-0 flex-1 wrap-anywhere">{parsed.text}</span>
            </span>
          ) : (
            <span className="block wrap-anywhere">{parsed.text}</span>
          );

        return (
          <div
            key={idx}
            data-annotated-line={hit ? tone : undefined}
            className={cn(
              "flex flex-wrap items-start justify-between gap-x-2 gap-y-1 rounded-r-sm px-2.5 py-1",
              hit
                ? tone === "ng"
                  ? "border-l-2 border-(--sent-back) bg-(--sent-back)/10 text-ink"
                  : "border-l-2 border-done bg-done/10 text-ink"
                : "border-l-2 border-transparent text-ink",
            )}
          >
            <div className="min-w-0 flex-1">{body}</div>
            {hit && label && (
              <span
                className={cn(
                  "shrink-0 self-center rounded-sm px-1.5 py-0.5 text-[11px] font-semibold leading-tight text-lit",
                  tone === "ng" ? "bg-(--sent-back)" : "bg-done",
                )}
              >
                {label}
              </span>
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
  const root = useWorkspaceInfo(info => info.root);
  const contentQuery = useQuery({
    queryKey: ["deliverable-content", root, url],
    enabled: !!root,
    staleTime: Infinity,
    queryFn: ({ signal }) => api.requestBytes(url, FILE_READ_BYTES, signal),
  });
  const needles = useEvidenceNeedles(excerptUrl);

  const lines = useMemo(() => {
    const raw = contentQuery.data ? decodeText(contentQuery.data) : null;
    if (raw === null) return null;
    return raw.split(/\r?\n/);
  }, [contentQuery.data]);

  const highlightSet = useMemo(() => {
    const set = new Set<number>();
    if (!lines || needles.length === 0) return set;
    for (let i = 0; i < lines.length; i++) {
      if (lineMatchesEvidence(lines[i]!, needles)) set.add(i);
    }
    return set;
  }, [lines, needles]);

  if (contentQuery.isPending) return <div className="py-4 text-sm text-muted">…</div>;
  if (!lines) return null;

  const firstHighlighted = highlightSet.size > 0 ? Math.min(...highlightSet) : -1;

  return (
    <div className="overflow-hidden rounded-md border border-rule bg-lit">
      <div className="flex items-center justify-between gap-2 border-b border-rule bg-bg/60 px-3 py-1.5 text-xs">
        <span className="truncate font-mono text-muted">{fileName}</span>
        {label && (
          <span
            className={cn(
              "shrink-0 rounded-sm px-1.5 py-0.5 text-[11px] font-semibold text-lit",
              tone === "ng" ? "bg-(--sent-back)" : "bg-done",
            )}
          >
            {label}
          </span>
        )}
      </div>
      <div className="max-h-96 overflow-auto py-1.5 font-mono text-xs leading-relaxed">
        {lines.map((line, idx) => {
          const hit = highlightSet.has(idx);
          return (
            <div
              key={idx}
              data-annotated-line={hit ? tone : undefined}
              className={cn(
                "flex gap-3 px-3 py-0.5",
                hit && (tone === "ng"
                  ? "border-l-2 border-(--sent-back) bg-(--sent-back)/10 text-ink"
                  : "border-l-2 border-done bg-done/10 text-ink"),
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
