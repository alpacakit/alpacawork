import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { z } from "zod";
import { deliverablePartPath, deliverableStoredPart } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Icon } from "@/components/ui/icon";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { decodeText } from "@/domain/text-bytes";
import { textClip } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import {
  AnnotatedDocument,
  AnnotatedImage,
  AnnotatedText,
  ProseLineView,
  parseProseLine,
  type MediaAnnotation,
  type MediaCrop,
} from "./AnnotatedMedia";
import { CODE_CORNER, CodeBlock, CodeCopy, CodeFrame } from "./CodeBlock";
import { lineMatchesEvidence, useDeliverableBytes, useEvidenceNeedles } from "./deliverable-data";
import {
  classifyDeliverablePart,
  rendersAsLineRows,
  type DeliverablePartMediaKind,
  type DeliverableSlideKey,
  type FocusComparison,
} from "./deliverable-view";
import { ExpandVideo, TaskAudio, TaskVideo } from "./TaskMedia";
import { WrapToggle } from "./WrapToggle";
import { useDiffColours } from "./diff/diff-colours";
import { describeDiff } from "./diff/diff-source";
import type { DiffSpan } from "./diff/diff-types";
import { DelimitedTable } from "./files/DelimitedFile";
import { HtmlFrame } from "./files/HtmlFrame";
import { MarkdownFile } from "./files/MarkdownFile";
import { FileLines } from "./viewer/FileLines";

export type StoredPart = z.infer<typeof deliverableStoredPart>;

export type TextHighlight = {
  excerptUrl: string;
  label?: string;
  tone: "ng" | "ok";
};

export function deliverableTypeBadge(path: string | null | undefined): string {
  if (!path) return "FILE";
  const lower = path.toLowerCase();
  if (/\.(md|mdx|markdown)$/.test(lower)) return "MD";
  if (/\.csv$/.test(lower)) return "CSV";
  if (/\.tsv$/.test(lower)) return "TSV";
  if (/\.json$/.test(lower)) return "JSON";
  if (/\.ya?ml$/.test(lower)) return "YAML";
  if (/\.(html?|htm)$/.test(lower)) return "HTML";
  if (/\.(diff|patch)$/.test(lower)) return "DIFF";
  if (/\.log$/.test(lower)) return "LOG";
  const ext = lower.split(".").pop();
  if (ext && ext.length <= 4 && ext !== lower) return ext.toUpperCase();
  return "TXT";
}

function isTextComparableKind(kind: DeliverablePartMediaKind): boolean {
  return kind === "markdown" || kind === "delimited" || kind === "json" || kind === "diff" || kind === "text";
}

export function isProsePath(path: string | null | undefined): boolean {
  if (!path) return false;
  return /\.(md|mdx|markdown|txt)$/i.test(path);
}

type DiffRowItem = {
  key: string;
  kind: "add" | "del" | "ctx" | "hunk" | "raw";
  rawLine: string;
  bodyFrom: number;
  lineIndex: number | null;
};

/** Flattens a parsed diff into unified display rows, shared by DeliverableTextDiff and DocumentTextDiff. */
function flattenDiffRows(
  diff: ReturnType<typeof describeDiff>,
  text: string,
  formatHunk: ((lineNo: number) => string) | null,
): { firstFilePath: string | null; stats: { added: number; deleted: number } | null; rows: DiffRowItem[] } {
  const out: DiffRowItem[] = [];
  if (diff.kind === "structured") {
    const firstFile = diff.files[0];
    const placeByHunk = new Map<number, number | null>();
    if (formatHunk) {
      for (const file of diff.files) {
        for (const hunk of file.hunks) {
          const atStart = (hunk.oldCount ? hunk.oldStart === 1 : hunk.oldStart === 0)
            && (hunk.newCount ? hunk.newStart === 1 : hunk.newStart === 0);
          placeByHunk.set(hunk.id, hunk === file.hunks[0] && atStart ? null : hunk.newCount ? hunk.newStart : hunk.oldStart);
        }
      }
    }
    for (const part of diff.parts) {
      if (part.kind === "file") continue;
      if (part.kind === "body") {
        const src = diff.lines[part.line]!;
        const rawLine = diff.text.slice(src.start, src.contentEnd);
        const hasPrefix = part.change === "add" || part.change === "del" || part.change === "ctx";
        out.push({
          key: `b-${part.line}`,
          kind: part.change,
          rawLine,
          bodyFrom: hasPrefix ? 1 : 0,
          lineIndex: part.line,
        });
      } else if (part.kind === "hunk") {
        if (formatHunk) {
          const lineNo = placeByHunk.get(part.hunk);
          if (lineNo !== null && lineNo !== undefined) {
            out.push({ key: `h-${part.hunk}`, kind: "hunk", rawLine: formatHunk(lineNo), bodyFrom: 0, lineIndex: null });
          }
        } else if (out.length > 0) {
          out.push({ key: `h-${part.hunk}`, kind: "hunk", rawLine: "", bodyFrom: 0, lineIndex: null });
        }
      } else if (part.kind === "raw") {
        for (let i = part.source[0]; i < part.source[1]; i++) {
          const src = diff.lines[i]!;
          out.push({
            key: `r-${i}`,
            kind: "raw",
            rawLine: diff.text.slice(src.start, src.contentEnd),
            bodyFrom: 0,
            lineIndex: null,
          });
        }
      }
    }
    return {
      firstFilePath: firstFile?.newPath ?? firstFile?.oldPath ?? null,
      stats: firstFile?.stats ?? null,
      rows: out,
    };
  }

  if (diff.kind === "lines") {
    let added = 0;
    let deleted = 0;
    diff.changes.forEach((kind, line) => {
      const src = diff.lines[line]!;
      const rawLine = diff.text.slice(src.start, src.contentEnd);
      if (kind === "add") added++;
      else if (kind === "del") deleted++;
      const hasPrefix = kind === "add" || kind === "del" || kind === "ctx";
      out.push({ key: `l-${line}`, kind, rawLine, bodyFrom: hasPrefix ? 1 : 0, lineIndex: null });
    });
    return { firstFilePath: null, stats: { added, deleted }, rows: out };
  }

  text.split(/\r?\n/).forEach((line, idx) => {
    out.push({ key: `p-${idx}`, kind: "raw", rawLine: line, bodyFrom: 0, lineIndex: null });
  });
  return { firstFilePath: null, stats: null, rows: out };
}

function paintDiffSpans(line: string, spans: readonly DiffSpan[] | null, from: number): ReactNode {
  if (!spans?.length) return line.slice(from);
  const parts: ReactNode[] = [];
  let at = from;
  for (const [start, end, light, dark] of spans) {
    if (start < at || end > line.length || start >= end) continue;
    if (start > at) parts.push(line.slice(at, start));
    parts.push(
      <span
        key={start}
        className="text-(--code-light) dark:text-(--code-dark)"
        style={{ "--code-light": light, "--code-dark": dark } as CSSProperties}
      >
        {line.slice(start, end)}
      </span>,
    );
    at = end;
  }
  if (at < line.length) parts.push(line.slice(at));
  return parts;
}

/**
 * Deliverable-focused unified diff viewer built on the shared diff parser and theme colours:
 * - Separates the diff +/- sign into a dedicated hairline gutter column so Markdown `- ` bullets never look like `--` or `+-`.
 * - Wraps lines by default so narrow center panes and 390px mobile never clip text off the right edge.
 * - Highlights lines matching NG text evidence directly inline with a crisp red accent and short badge.
 */
function DeliverableTextDiff({
  text,
  fileName,
  textHighlight,
  full = true,
}: {
  text: string;
  fileName?: string;
  textHighlight?: TextHighlight | null;
  full?: boolean;
}) {
  const { t } = useTranslation("reader");
  const diff = useMemo(() => describeDiff(text), [text]);
  const [wrapped, setWrapped] = useState(true);
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  const colours = useDiffColours(diff.kind === "structured" ? diff : null, frame);
  const painted = diff.kind === "structured" && colours?.length === diff.lines.length ? colours : null;
  const needles = useEvidenceNeedles(textHighlight?.excerptUrl);

  const { headerName, stats, rows } = useMemo(() => {
    const flat = flattenDiffRows(diff, text, lineNo => `⋯ ${t("diff.line", { line: lineNo })}`);
    return {
      headerName: fileName ?? flat.firstFilePath ?? "",
      stats: flat.stats,
      rows: flat.rows,
    };
  }, [diff, fileName, t, text]);

  return (
    <CodeFrame ref={setFrame} data-deliverable-diff="" className="overflow-hidden p-0">
      <div className="flex items-center gap-(--inbox-sp-2) border-b border-line bg-(--inbox-fill) px-(--inbox-sp-3) py-1.5 font-sans">
        <span className="min-w-0 flex-1 truncate font-mono text-xs font-semibold text-ink">{headerName || "diff"}</span>
        {stats && (stats.added > 0 || stats.deleted > 0) && (
          <span className="shrink-0 text-xs tabular-nums">
            {stats.added > 0 && <span className="text-done">+{stats.added}</span>}
            {stats.added > 0 && stats.deleted > 0 && " "}
            {stats.deleted > 0 && <span className="text-error">−{stats.deleted}</span>}
          </span>
        )}
        <span className="flex shrink-0 items-center gap-1.5">
          <WrapToggle wrapped={wrapped} onWrap={setWrapped} className={CODE_CORNER} />
          <CodeCopy text={text} className={CODE_CORNER} />
        </span>
      </div>

      <div className={cn("font-mono text-xs", !wrapped && "overflow-x-auto", !full && `${PICTURE_CAP} overflow-y-auto`)}>
        {rows.map(row => {
          if (row.kind === "hunk") {
            return (
              <div key={row.key} className="border-y border-line bg-(--inbox-fill) px-(--inbox-sp-3) py-(--inbox-sp-1) font-sans text-xs text-aside">
                {row.rawLine}
              </div>
            );
          }
          const bodyText = row.rawLine.slice(row.bodyFrom);
          const flagged =
            !!textHighlight &&
            (row.kind === "add" || row.kind === "ctx") &&
            lineMatchesEvidence(bodyText, needles);
          const gutterSign = row.kind === "add" ? "+" : row.kind === "del" ? "−" : "";
          const spans = row.lineIndex !== null ? (painted?.[row.lineIndex] ?? null) : null;
          return (
            <div
              key={row.key}
              data-diff-line={row.kind}
              data-diff-flagged={flagged ? textHighlight.tone : undefined}
              className={cn(
                "flex min-w-0 items-stretch",
                flagged && (textHighlight.tone === "ng"
                  ? "border-l-2 border-(--sent-back) bg-verdict-ng-wash"
                  : "border-l-2 border-done bg-verdict-ok-wash"),
                !flagged && row.kind === "add" && "border-l-2 border-transparent bg-diff-add",
                !flagged && row.kind === "del" && "border-l-2 border-transparent bg-diff-del",
                !flagged && (row.kind === "ctx" || row.kind === "raw") && "border-l-2 border-transparent",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "flex w-6 shrink-0 select-none items-start justify-center border-r border-line py-0.5 text-xs font-semibold",
                  row.kind === "add" ? "text-done" : row.kind === "del" ? "text-error" : "text-soft",
                )}
              >
                {gutterSign}
              </span>
              <span
                className={cn(
                  "min-w-0 flex-1 px-(--inbox-sp-2) py-0.5 text-ink",
                  wrapped ? "whitespace-pre-wrap wrap-anywhere" : "whitespace-pre",
                  row.kind === "raw" && "text-aside",
                )}
              >
                {paintDiffSpans(row.rawLine, spans, row.bodyFrom) || " "}
              </span>
              {flagged && (
                <span
                  className={cn(
                    "mr-2 my-0.5 shrink-0 self-start rounded-(--inbox-r-sm) px-1.5 py-0.5 font-sans text-micro font-semibold text-(--inbox-on-status,var(--lit))",
                    textHighlight.tone === "ng" ? "bg-(--sent-back)" : "bg-done",
                  )}
                >
                  {textHighlight.label || t("deliverable.verdictNg")}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </CodeFrame>
  );
}

/**
 * Human-readable prose diff for Markdown and plain-text deliverables.
 * Keeps the single diff parser (`describeDiff`) while stripping developer diff chrome
 * (filename headers, +/- counts, hunk line numbers, wrap/copy toolbar, raw Markdown syntax).
 */
function DocumentTextDiff({
  text,
  textHighlight,
  full = true,
}: {
  text: string;
  textHighlight?: TextHighlight | null;
  full?: boolean;
}) {
  const { t } = useTranslation("reader");
  const diff = useMemo(() => describeDiff(text), [text]);
  const needles = useEvidenceNeedles(textHighlight?.excerptUrl);

  const rows = useMemo(() => flattenDiffRows(diff, text, null).rows, [diff, text]);

  return (
    <div
      data-document-diff=""
      className={cn(
        "flex flex-col gap-(--inbox-sp-1) font-sans text-ink",
        !full && `${PICTURE_CAP} overflow-auto`,
      )}
    >
      {rows.map(row => {
        if (row.kind === "hunk") {
          return <hr key={row.key} className="my-1.5 border-0 border-t border-dashed border-line" />;
        }
        const body = row.rawLine.slice(row.bodyFrom);
        const parsed = parseProseLine(body);
        if (parsed.kind === "blank") return <div key={row.key} className="h-1.5" aria-hidden="true" />;
        const flagged =
          !!textHighlight &&
          (row.kind === "add" || row.kind === "ctx") &&
          lineMatchesEvidence(body, needles);
        const isDel = row.kind === "del";
        const isAdd = row.kind === "add";

        return (
          <div
            key={row.key}
            data-diff-line={row.kind}
            data-diff-flagged={flagged ? textHighlight.tone : undefined}
            className={cn(
              "flex flex-wrap items-start justify-between gap-x-(--inbox-sp-2) gap-y-(--inbox-sp-1) rounded-r-(--inbox-r-sm) px-(--inbox-sp-2) py-(--inbox-sp-1)",
              flagged && (textHighlight.tone === "ng"
                ? "border-l-2 border-(--sent-back) bg-verdict-ng-wash text-ink"
                : "border-l-2 border-done bg-verdict-ok-wash text-ink"),
              !flagged && isAdd && "border-l-2 border-diff-add-line bg-diff-add text-ink",
              !flagged && isDel && "border-l-2 border-diff-del-line bg-diff-del text-muted",
              !flagged && !isAdd && !isDel && "border-l-2 border-transparent text-soft",
            )}
          >
            <div className="min-w-0 flex-1 basis-40">
              <ProseLineView parsed={parsed} struck={isDel} />
            </div>
            {flagged && (
              <span
                className={cn(
                  "max-w-full shrink-0 self-center wrap-anywhere rounded-(--inbox-r-sm) px-1.5 py-0.5 text-xs font-semibold text-(--inbox-on-status,var(--lit))",
                  textHighlight.tone === "ng" ? "bg-(--sent-back)" : "bg-done",
                )}
              >
                {textHighlight.label || t("deliverable.verdictNg")}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A picture or inline diff fills the width it is given up to this height, fitting one screen while keeping text readable. */
const PICTURE_CAP = "max-h-[min(70vh,32rem)]";

/** Shared vertical stack of focused change parts, reused by DeliverableFrame and DeliverableStage. */
export function DeliverableChangeStack({
  id,
  version,
  parts,
  full,
  titlePrefix,
  onFollow,
  onOpenPart,
  triggerPropsFor,
  textHighlight,
  showSource = false,
}: {
  id: string;
  version: number;
  parts: readonly StoredPart[];
  full: boolean;
  titlePrefix: string;
  onFollow?: (taskId: string) => void;
  onOpenPart?: (slideKey: DeliverableSlideKey, from: HTMLElement | null) => void;
  triggerPropsFor?: (slideKey: DeliverableSlideKey) => Record<string, string | undefined> | undefined;
  textHighlight?: TextHighlight | null;
  showSource?: boolean;
}) {
  return (
    <div data-change-parts="" className={cn("flex min-w-0 flex-col", full ? "gap-(--inbox-sp-4)" : "gap-(--inbox-sp-3)")}>
      {parts.map((cp, idx) => {
        const slideKey = `change:${cp.label}`;
        return (
          <div
            key={cp.label}
            className={cn(
              "flex min-w-0 flex-col gap-(--inbox-sp-2)",
              idx > 0 && (full ? "border-t border-line pt-(--inbox-sp-4)" : "border-t border-line pt-(--inbox-sp-3)"),
            )}
          >
            {parts.length > 1 && (
              <p className="m-0 text-xs font-semibold text-ink">{cp.label}</p>
            )}
            <DeliverablePartView
              id={id}
              version={version}
              part={cp}
              full={full}
              title={parts.length > 1 ? `${titlePrefix} · ${cp.label}` : titlePrefix}
              onFollow={onFollow}
              onOpenMedia={onOpenPart ? from => onOpenPart(slideKey, from) : undefined}
              mediaTriggerProps={triggerPropsFor?.(slideKey)}
              textHighlight={textHighlight}
              showSource={showSource}
            />
          </div>
        );
      })}
    </div>
  );
}

export function DeliverablePartView({
  id,
  version,
  part,
  full,
  title,
  onFollow,
  imageAnnotations,
  imageCrop,
  onOpenMedia,
  mediaTriggerProps,
  proseLines,
  textHighlight,
  showSource = false,
}: {
  id: string;
  version: number;
  part: StoredPart;
  full: boolean;
  title?: string;
  onFollow?: (taskId: string) => void;
  imageAnnotations?: readonly MediaAnnotation[];
  imageCrop?: MediaCrop | null;
  onOpenMedia?: (from: HTMLElement | null) => void;
  mediaTriggerProps?: Record<string, string | undefined>;
  proseLines?: boolean;
  textHighlight?: TextHighlight | null;
  showSource?: boolean;
}) {
  const { t } = useTranslation("reader");
  const videoTriggerRef = useRef<HTMLButtonElement>(null);
  const name = part.path ?? part.label;
  const kind = classifyDeliverablePart(part);
  const url = deliverablePartPath(id, version, part.label);
  const usesFileLines = full && rendersAsLineRows(part, showSource, !!textHighlight);
  const needsBytes = kind === "markdown" || kind === "delimited" || kind === "json" || kind === "diff" || kind === "text" || (kind === "html" && showSource);
  const bytes = useDeliverableBytes(url, needsBytes);

  useEffect(() => {
    if (usesFileLines) void import("./diff/diff-runtime").then(runtime => runtime.startPainting());
  }, [usesFileLines]);

  const formattedText = useMemo(() => {
    if (!bytes.data) return null;
    const text = decodeText(bytes.data);
    if (text === null) return null;
    if (kind === "json") {
      try {
        return JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        return text;
      }
    }
    return text;
  }, [bytes.data, kind]);

  if (part.kind !== "file") {
    const href = part.kind === "commit" ? null : part.ref;
    if (href && /^https?:\/\//i.test(href)) {
      return (
        <a
          className="inline-link inline-flex min-h-11 items-center gap-1.5 break-all text-sm"
          href={href}
          target="_blank"
          rel="noreferrer"
        >
          <Icon name="expand" className="size-3.5 shrink-0 text-muted" />
          <span>{href}</span>
        </a>
      );
    }
    return (
      <div className="inline-flex min-h-11 items-center gap-(--inbox-sp-2) rounded-(--inbox-r-sm) border border-line bg-(--inbox-fill) px-(--inbox-sp-3) py-1.5 text-sm">
        <span className="text-xs text-muted">{part.kind}</span>
        <code className="font-mono text-xs break-all text-ink">{part.ref}</code>
        {part.ref && <CopyButton clip={() => textClip(part.ref!)} label={t("reportFeed.copy")} className="size-7" />}
      </div>
    );
  }

  if (kind === "html" && !showSource) return <HtmlFrame url={url} name={name} />;

  if (kind === "image") {
    const imageAlt = title
      ? `${title} · ${t("deliverable.version", { n: version })}`
      : t("deliverable.version", { n: version });
    return (
      <AnnotatedImage
        src={url}
        alt={imageAlt}
        annotations={imageAnnotations ?? []}
        crop={imageCrop}
        onOpen={onOpenMedia}
        triggerProps={mediaTriggerProps}
        maxHeightClass={PICTURE_CAP}
      />
    );
  }

  if (kind === "video") {
    const videoAlt = title
      ? `${title} · ${t("deliverable.version", { n: version })}`
      : t("deliverable.version", { n: version });
    return (
      <span className="relative block w-fit max-w-full">
        <TaskVideo
          src={url}
          aria-label={videoAlt}
          className={cn("block max-w-full rounded-(--inbox-r-md) border border-line object-contain", PICTURE_CAP)}
        />
        {onOpenMedia && (
          <ExpandVideo
            buttonRef={videoTriggerRef}
            onClick={() => onOpenMedia(videoTriggerRef.current)}
            triggerProps={mediaTriggerProps}
          />
        )}
      </span>
    );
  }

  if (kind === "audio") {
    const audioAlt = title
      ? `${title} · ${t("deliverable.version", { n: version })}`
      : t("deliverable.version", { n: version });
    return <TaskAudio src={url} label={audioAlt} className="w-full" />;
  }

  if (needsBytes) {
    if (bytes.isPending) return <RegionSkeleton shape="text" />;
    if (bytes.data && formattedText !== null) {
      if (usesFileLines) {
        return <FileLines path={name} text={formattedText} />;
      }
      if (kind === "diff") return <DeliverableTextDiff text={formattedText} fileName={name} textHighlight={textHighlight} full={full} />;
      if ((proseLines || textHighlight) && isProsePath(name)) {
        return <AnnotatedDocument url={url} embedded={!full} {...textHighlight} />;
      }
      if (kind === "markdown") {
        return (
          <div className={cn(!full && "max-h-80 overflow-auto")}>
            <MarkdownFile text={formattedText} task={null} sourceFile={name} onFollow={onFollow ?? (() => {})} />
          </div>
        );
      }
      if (kind === "delimited") {
        return <DelimitedTable bytes={bytes.data} name={name} url={url} />;
      }
      if (textHighlight) {
        return (
          <AnnotatedText
            url={url}
            fileName={name}
            excerptUrl={textHighlight.excerptUrl}
            label={textHighlight.label}
            tone={textHighlight.tone}
          />
        );
      }
      return (
        <div className="flex min-w-0 flex-col gap-1.5">
          <CodeBlock text={formattedText} path={name} className={cn(!full && "max-h-80 overflow-auto")} />
        </div>
      );
    }
  }

  return (
    <a
      className="inline-link inline-flex min-h-11 items-center gap-1.5 text-sm"
      href={url}
      target="_blank"
      rel="noreferrer"
    >
      <Icon name="file" className="size-4 text-muted" />
      <span>{name}</span>
      {typeof part.bytes === "number" && <span className="tabular-nums text-muted">({part.bytes.toLocaleString()} B)</span>}
      <span>· {t("deliverable.open")}</span>
    </a>
  );
}

export function DeliverablePartCompare({
  id,
  title,
  fromVersion,
  toVersion,
  fromPart,
  toPart,
  diff,
  focusComparisons = [],
  compareWhole,
  preferWholeCompare = false,
  full = true,
  onFollow,
  onCompareWholeChange,
  onOpenPart,
  triggerPropsFor,
  fromImageAnnotations,
  fromTextHighlight,
  toImageAnnotations,
  toTextHighlight,
}: {
  id: string;
  title?: string;
  fromVersion: number;
  toVersion: number;
  fromPart: StoredPart | null;
  toPart: StoredPart | null;
  diff: string | null;
  focusComparisons?: readonly FocusComparison<StoredPart>[];
  compareWhole?: boolean;
  preferWholeCompare?: boolean;
  full?: boolean;
  onFollow?: (taskId: string) => void;
  onCompareWholeChange?: (showWhole: boolean) => void;
  onOpenPart?: (slideKey: DeliverableSlideKey, from: HTMLElement | null) => void;
  triggerPropsFor?: (slideKey: DeliverableSlideKey) => Record<string, string | undefined> | undefined;
  fromImageAnnotations?: readonly MediaAnnotation[];
  fromTextHighlight?: TextHighlight | null;
  toImageAnnotations?: readonly MediaAnnotation[];
  toTextHighlight?: TextHighlight | null;
}) {
  const { t } = useTranslation("reader");
  const sample = toPart ?? fromPart;
  const kind = sample ? classifyDeliverablePart(sample) : "binary";
  const textComparable = isTextComparableKind(kind);
  const prose = isProsePath(sample?.path);
  const [sideBySide, setSideBySide] = useState(false);
  const showWhole = compareWhole ?? preferWholeCompare;

  const hasFocus = focusComparisons.length > 0;
  const hasWhole = !!(fromPart || toPart);
  const usingFocus = hasFocus && !showWhole;
  const showUnifiedDiff = !!diff && textComparable && !sideBySide;
  const labeledDiff = useMemo(() => {
    if (!diff) return null;
    const targetPath = sample?.path;
    if (!targetPath) return diff;
    return diff
      .replace(/^--- (?:a\/)?before\b/m, `--- ${targetPath}`)
      .replace(/^\+\+\+ (?:b\/)?after\b/m, `+++ ${targetPath}`);
  }, [diff, sample?.path]);

  return (
    <div className="@container/comparison flex min-w-0 flex-col gap-(--inbox-sp-3)">
      <div className="flex flex-wrap items-center justify-between gap-(--inbox-sp-2)">
        <span className="text-xs font-medium tabular-nums text-muted">
          {t("deliverable.range", { from: fromVersion, to: toVersion })}
        </span>
        {diff && textComparable && (
          <Button
            variant="quiet"
            data-stage-toggle=""
            data-compare-side-by-side=""
            aria-pressed={sideBySide}
            onClick={() => setSideBySide(prev => !prev)}
            className="h-(--inbox-ctrl-sm-h) min-h-(--inbox-ctrl-sm-h) gap-1.5 px-(--inbox-sp-2) text-xs whitespace-nowrap"
          >
            <Icon name="columns" className="size-3.5" />
            <span>{t("deliverable.sideBySide")}</span>
          </Button>
        )}
        {hasFocus && hasWhole && (
          <Button
            variant="quiet"
            data-stage-toggle=""
            data-compare-whole=""
            aria-pressed={showWhole}
            onClick={() => onCompareWholeChange?.(!showWhole)}
            className="h-(--inbox-ctrl-sm-h) min-h-(--inbox-ctrl-sm-h) px-(--inbox-sp-2) text-xs whitespace-nowrap"
          >
            <span>{t("deliverable.compareWhole")}</span>
          </Button>
        )}
      </div>

      {showUnifiedDiff && labeledDiff ? (
        prose ? (
          <DocumentTextDiff text={labeledDiff} textHighlight={toTextHighlight} full={full} />
        ) : (
          <DeliverableTextDiff
            text={labeledDiff}
            fileName={sample?.path ?? sample?.label}
            textHighlight={toTextHighlight}
            full={full}
          />
        )
      ) : usingFocus ? (
        <div data-focus-compare="" className="flex min-w-0 flex-col gap-(--inbox-sp-3)">
          {focusComparisons.map((fc, idx) => (
            <div
              key={fc.label}
              className={cn(
                "flex min-w-0 flex-col gap-(--inbox-sp-2)",
                idx > 0 && "border-t border-line pt-(--inbox-sp-3)",
              )}
            >
              {focusComparisons.length > 1 && (
                <p className="m-0 text-xs font-semibold text-ink">{fc.label}</p>
              )}
              <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-(--inbox-sp-3) @max-[30rem]/comparison:grid-cols-1">
                {([
                  ["from", fromVersion, fc.fromPart, fc.crop],
                  ["to", toVersion, fc.toPart, null],
                ] as const).map(([side, ver, part, crop]) => {
                  const slideKey = `focus:${fc.label}:${side}`;
                  return (
                    <div
                      key={side}
                      className="flex min-w-0 flex-col gap-(--inbox-sp-1)"
                    >
                      <div className="flex items-center justify-between gap-(--inbox-sp-2)">
                        <span className={cn("text-micro font-medium tabular-nums", side === "to" ? "text-ink" : "text-muted")}>
                          {t("deliverable.version", { n: ver })}
                        </span>
                      </div>
                      <DeliverablePartView
                        id={id}
                        version={ver}
                        part={part}
                        full
                        title={focusComparisons.length > 1 ? (title ? `${title} · ${fc.label}` : fc.label) : title}
                        onFollow={onFollow}
                        imageCrop={crop}
                        onOpenMedia={onOpenPart ? from => onOpenPart(slideKey, from) : undefined}
                        mediaTriggerProps={triggerPropsFor?.(slideKey)}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ) : (
        // In a narrow column text stacks, and so do wide pictures, which side by side would be too small to read; tall
        // pictures (phone screens) stay side by side, so both versions are seen at once.
        <div className={cn("grid grid-cols-[repeat(2,minmax(0,1fr))] gap-(--inbox-sp-3)", kind === "image"
          ? "@max-[30rem]/comparison:has-[[data-picture=wide]]:grid-cols-1"
          : "@max-[30rem]/comparison:grid-cols-1")}>
          {([
            ["from", fromVersion, fromPart],
            ["to", toVersion, toPart],
          ] as const).map(([side, ver, part]) => {
            const slideKey = `compare:${side}:${part?.label ?? ""}`;
            return (
              <div
                key={side}
                className={cn(
                  "flex min-w-0 flex-col gap-(--inbox-sp-1)",
                  // A picture has its own frame; a second box around it only takes width from it.
                  kind !== "image" && "rounded-(--inbox-r-sm) border border-line bg-(--inbox-fill) p-(--inbox-sp-3)",
                )}
              >
                <div className="flex items-center justify-between gap-(--inbox-sp-2)">
                  <span className={cn("text-micro font-medium tabular-nums", side === "to" ? "text-ink" : "text-muted")}>
                    {t("deliverable.version", { n: ver })}
                  </span>
                  {side === "to" && !fromPart && <span className="text-micro text-done">{t("deliverable.added", { n: ver })}</span>}
                  {side === "to" && !toPart && <span className="text-micro text-(--sent-back)">{t("deliverable.removed", { n: ver })}</span>}
                </div>
                {part ? (
                  <DeliverablePartView
                    id={id}
                    version={ver}
                    part={part}
                    full={full}
                    title={title}
                    onFollow={onFollow}
                    imageAnnotations={side === "to" ? toImageAnnotations : fromImageAnnotations}
                    onOpenMedia={onOpenPart ? from => onOpenPart(slideKey, from) : undefined}
                    mediaTriggerProps={triggerPropsFor?.(slideKey)}
                    proseLines={!!(fromTextHighlight || toTextHighlight)}
                    textHighlight={side === "to" ? toTextHighlight : fromTextHighlight}
                  />
                ) : (
                  <Message tone="empty" size="line" title="—" className="justify-center py-(--inbox-sp-4)" />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
