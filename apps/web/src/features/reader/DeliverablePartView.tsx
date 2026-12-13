import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { z } from "zod";
import { deliverablePartPath, deliverableStoredPart, fileFormat } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import { CopyButton } from "@/components/ui/copy-button";
import { useWorkspaceInfo } from "@/data/queries";
import { api, FILE_READ_BYTES } from "@/data/resources";
import { decodeText } from "@/domain/text-bytes";
import { textClip } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import {
  AnnotatedDocument,
  AnnotatedImage,
  AnnotatedText,
  lineMatchesEvidence,
  parseProseLine,
  useEvidenceNeedles,
  type MediaAnnotation,
} from "./AnnotatedMedia";
import { CODE_CORNER, CodeBlock, CodeCopy, CodeFrame } from "./CodeBlock";
import { WrapToggle } from "./WrapToggle";
import { useDiffColours } from "./diff/diff-colours";
import { describeDiff } from "./diff/diff-source";
import type { DiffSpan } from "./diff/diff-types";
import { DelimitedTable } from "./files/DelimitedFile";
import { HtmlFrame, isHtml } from "./files/HtmlFrame";
import { MarkdownFile } from "./files/MarkdownFile";

export type StoredPart = z.infer<typeof deliverableStoredPart>;

export type PartMediaKind = "image" | "video" | "audio" | "html" | "markdown" | "delimited" | "json" | "diff" | "text" | "binary" | "ref";

export type TextHighlight = {
  excerptUrl: string;
  label?: string;
  tone: "ng" | "ok";
};

export function classifyPart(part: StoredPart): PartMediaKind {
  if (part.kind !== "file") return "ref";
  const name = (part.path ?? part.label).toLowerCase();
  if (isHtml(name)) return "html";
  const format = fileFormat(name);
  if (format?.kind === "image") return "image";
  if (format?.kind === "video") return "video";
  if (format?.kind === "audio") return "audio";
  if (format?.kind === "diff") return "diff";
  if (/\.(md|mdx|markdown)$/.test(name)) return "markdown";
  if (/\.(csv|tsv)$/.test(name)) return "delimited";
  if (/\.json$/.test(name)) return "json";
  if (format && !format.kind) return "text";
  if (/\.(txt|log|yml|yaml|toml|ini|conf|env|sql|sh|ts|tsx|js|jsx|py|go|rs|css|xml|svg)$/.test(name)) return "text";
  return "binary";
}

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

export function isTextComparableKind(kind: PartMediaKind): boolean {
  return kind === "markdown" || kind === "delimited" || kind === "json" || kind === "diff" || kind === "text";
}

export function isProsePath(path: string | null | undefined): boolean {
  if (!path) return false;
  return /\.(md|mdx|markdown|txt)$/i.test(path);
}

function usePartBytes(url: string, enabled: boolean) {
  const root = useWorkspaceInfo(info => info.root);
  return useQuery({
    queryKey: ["deliverable-content", root, url],
    enabled: enabled && !!root,
    staleTime: Infinity,
    queryFn: ({ signal }) => api.requestBytes(url, FILE_READ_BYTES, signal),
  });
}

export function SegmentedSwitch<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (next: T) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex items-center rounded-sm border border-lit-line bg-bg p-0.5 text-xs">
      {options.map(option => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "min-h-7 cursor-pointer rounded-[3px] px-2.5 font-medium whitespace-nowrap transition-colors narrow:min-h-9",
            value === option.value ? "bg-lit text-ink shadow-xs" : "text-muted hover:text-ink",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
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
export function DeliverableTextDiff({
  text,
  fileName,
  textHighlight,
}: {
  text: string;
  fileName?: string;
  textHighlight?: TextHighlight | null;
}) {
  const { t } = useTranslation("reader");
  const diff = useMemo(() => describeDiff(text), [text]);
  const [wrapped, setWrapped] = useState(true);
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  const colours = useDiffColours(diff.kind === "structured" ? diff : null, frame);
  const painted = diff.kind === "structured" && colours?.length === diff.lines.length ? colours : null;
  const needles = useEvidenceNeedles(textHighlight?.excerptUrl);

  type DiffRowItem = {
    key: string;
    kind: "add" | "del" | "ctx" | "hunk" | "raw";
    rawLine: string;
    bodyFrom: number;
    spans: readonly DiffSpan[] | null;
  };

  const { headerName, stats, rows } = useMemo(() => {
    const out: DiffRowItem[] = [];
    if (diff.kind === "structured") {
      const firstFile = diff.files[0];
      const placeByHunk = new Map<number, number | null>();
      for (const file of diff.files) {
        for (const hunk of file.hunks) {
          const atStart = (hunk.oldCount ? hunk.oldStart === 1 : hunk.oldStart === 0)
            && (hunk.newCount ? hunk.newStart === 1 : hunk.newStart === 0);
          placeByHunk.set(hunk.id, hunk === file.hunks[0] && atStart ? null : hunk.newCount ? hunk.newStart : hunk.oldStart);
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
            spans: painted?.[part.line] ?? null,
          });
        } else if (part.kind === "hunk") {
          const lineNo = placeByHunk.get(part.hunk);
          if (lineNo !== null && lineNo !== undefined) {
            out.push({
              key: `h-${part.hunk}`,
              kind: "hunk",
              rawLine: `⋯ ${t("diff.line", { line: lineNo })}`,
              bodyFrom: 0,
              spans: null,
            });
          }
        } else if (part.kind === "raw") {
          for (let i = part.source[0]; i < part.source[1]; i++) {
            const src = diff.lines[i]!;
            out.push({
              key: `r-${i}`,
              kind: "raw",
              rawLine: diff.text.slice(src.start, src.contentEnd),
              bodyFrom: 0,
              spans: null,
            });
          }
        }
      }
      return {
        headerName: fileName ?? firstFile?.newPath ?? firstFile?.oldPath ?? "",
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
        out.push({ key: `l-${line}`, kind, rawLine, bodyFrom: hasPrefix ? 1 : 0, spans: null });
      });
      return { headerName: fileName ?? "", stats: { added, deleted }, rows: out };
    }

    text.split(/\r?\n/).forEach((line, idx) => {
      out.push({ key: `p-${idx}`, kind: "raw", rawLine: line, bodyFrom: 0, spans: null });
    });
    return { headerName: fileName ?? "", stats: null, rows: out };
  }, [diff, fileName, painted, t, text]);

  return (
    <CodeFrame ref={setFrame} data-deliverable-diff="" className="p-0 overflow-hidden">
      <div className="flex items-center gap-2 border-b border-rule bg-rule/50 px-3 py-1.5 font-sans">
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

      <div className={cn("font-mono text-xs leading-relaxed", !wrapped && "overflow-x-auto")}>
        {rows.map(row => {
          if (row.kind === "hunk") {
            return (
              <div key={row.key} className="border-y border-rule/60 bg-bg/50 px-3 py-1 font-sans text-xs text-aside">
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
          return (
            <div
              key={row.key}
              data-diff-line={row.kind}
              data-diff-flagged={flagged ? textHighlight.tone : undefined}
              className={cn(
                "flex min-w-0 items-stretch",
                flagged && (textHighlight.tone === "ng"
                  ? "border-l-2 border-(--sent-back) bg-(--sent-back)/12"
                  : "border-l-2 border-done bg-done/12"),
                !flagged && row.kind === "add" && "border-l-2 border-transparent bg-diff-add",
                !flagged && row.kind === "del" && "border-l-2 border-transparent bg-diff-del",
                !flagged && (row.kind === "ctx" || row.kind === "raw") && "border-l-2 border-transparent",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "flex w-6 shrink-0 select-none items-start justify-center border-r border-rule/50 py-0.5 text-[11px] font-semibold",
                  row.kind === "add" ? "text-done" : row.kind === "del" ? "text-error" : "text-muted/50",
                )}
              >
                {gutterSign}
              </span>
              <span
                className={cn(
                  "min-w-0 flex-1 px-2.5 py-0.5 text-ink",
                  wrapped ? "whitespace-pre-wrap wrap-anywhere" : "whitespace-pre",
                  row.kind === "raw" && "text-aside",
                )}
              >
                {paintDiffSpans(row.rawLine, row.spans, row.bodyFrom) || " "}
              </span>
              {flagged && (
                <span
                  className={cn(
                    "mr-2 my-0.5 shrink-0 self-start rounded-sm px-1.5 py-0.5 font-sans text-[10px] font-semibold leading-tight text-lit",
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
export function DocumentTextDiff({
  text,
  textHighlight,
}: {
  text: string;
  textHighlight?: TextHighlight | null;
}) {
  const { t } = useTranslation("reader");
  const diff = useMemo(() => describeDiff(text), [text]);
  const needles = useEvidenceNeedles(textHighlight?.excerptUrl);

  type Row = {
    key: string;
    kind: "add" | "del" | "ctx" | "hunk" | "raw";
    body: string;
  };

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    if (diff.kind === "structured") {
      for (const part of diff.parts) {
        if (part.kind === "file") continue;
        if (part.kind === "body") {
          const src = diff.lines[part.line]!;
          const rawLine = diff.text.slice(src.start, src.contentEnd);
          const hasPrefix = part.change === "add" || part.change === "del" || part.change === "ctx";
          out.push({ key: `b-${part.line}`, kind: part.change, body: hasPrefix ? rawLine.slice(1) : rawLine });
        } else if (part.kind === "hunk" && out.length > 0) {
          out.push({ key: `h-${part.hunk}`, kind: "hunk", body: "" });
        } else if (part.kind === "raw") {
          for (let i = part.source[0]; i < part.source[1]; i++) {
            const src = diff.lines[i]!;
            out.push({ key: `r-${i}`, kind: "raw", body: diff.text.slice(src.start, src.contentEnd) });
          }
        }
      }
      return out;
    }
    if (diff.kind === "lines") {
      diff.changes.forEach((kind, line) => {
        const src = diff.lines[line]!;
        const rawLine = diff.text.slice(src.start, src.contentEnd);
        const hasPrefix = kind === "add" || kind === "del" || kind === "ctx";
        out.push({ key: `l-${line}`, kind, body: hasPrefix ? rawLine.slice(1) : rawLine });
      });
      return out;
    }
    text.split(/\r?\n/).forEach((line, idx) => out.push({ key: `p-${idx}`, kind: "raw", body: line }));
    return out;
  }, [diff, text]);

  return (
    <div
      data-document-diff=""
      className="flex flex-col gap-1 rounded-md border border-rule bg-lit px-4 py-3.5 font-sans text-sm leading-relaxed text-ink"
    >
      {rows.map(row => {
        if (row.kind === "hunk") {
          return <hr key={row.key} className="my-1.5 border-0 border-t border-dashed border-rule" />;
        }
        const parsed = parseProseLine(row.body);
        if (parsed.kind === "blank") return <div key={row.key} className="h-1.5" aria-hidden="true" />;
        const flagged =
          !!textHighlight &&
          (row.kind === "add" || row.kind === "ctx") &&
          lineMatchesEvidence(row.body, needles);
        const isDel = row.kind === "del";
        const isAdd = row.kind === "add";

        const content =
          parsed.kind === "heading" ? (
            <span
              className={cn(
                "block font-semibold",
                parsed.level === 1 ? "text-base" : "text-sm",
                isDel ? "line-through text-muted" : "text-ink",
              )}
            >
              {parsed.text}
            </span>
          ) : parsed.kind === "bullet" ? (
            <span className="flex items-start gap-2">
              <span aria-hidden="true" className="select-none text-muted">・</span>
              <span className={cn("min-w-0 flex-1 wrap-anywhere", isDel && "line-through text-muted")}>
                {parsed.text}
              </span>
            </span>
          ) : (
            <span className={cn("block wrap-anywhere", isDel && "line-through text-muted")}>{parsed.text}</span>
          );

        return (
          <div
            key={row.key}
            data-diff-line={row.kind}
            data-diff-flagged={flagged ? textHighlight.tone : undefined}
            className={cn(
              "flex flex-wrap items-start justify-between gap-x-2 gap-y-1 rounded-r-sm px-2.5 py-1",
              flagged && (textHighlight.tone === "ng"
                ? "border-l-2 border-(--sent-back) bg-(--sent-back)/12 text-ink"
                : "border-l-2 border-done bg-done/12 text-ink"),
              !flagged && isAdd && "border-l-2 border-done/60 bg-diff-add text-ink",
              !flagged && isDel && "border-l-2 border-error/50 bg-diff-del text-muted",
              !flagged && !isAdd && !isDel && "border-l-2 border-transparent text-soft",
            )}
          >
            <div className="min-w-0 flex-1">{content}</div>
            {flagged && (
              <span
                className={cn(
                  "shrink-0 self-center rounded-sm px-1.5 py-0.5 text-[11px] font-semibold leading-tight text-lit",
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

export function DeliverablePartView({
  id,
  version,
  part,
  full,
  title,
  onFollow,
  imageAnnotations,
  imageExpanded,
  onImageExpandedChange,
  textHighlight,
}: {
  id: string;
  version: number;
  part: StoredPart;
  full: boolean;
  title?: string;
  onFollow?: (taskId: string) => void;
  imageAnnotations?: readonly MediaAnnotation[];
  imageExpanded?: boolean;
  onImageExpandedChange?: (next: boolean) => void;
  textHighlight?: TextHighlight | null;
}) {
  const { t } = useTranslation("reader");
  const name = part.path ?? part.label;
  const kind = classifyPart(part);
  const url = deliverablePartPath(id, version, part.label);
  const needsBytes = kind === "markdown" || kind === "delimited" || kind === "json" || kind === "diff" || kind === "text";
  const bytes = usePartBytes(url, needsBytes);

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
      <div className="inline-flex min-h-11 items-center gap-2 rounded-sm border border-rule bg-bg px-3 py-1.5 text-sm">
        <span className="text-xs text-muted">{part.kind}</span>
        <code className="font-mono text-xs break-all text-ink">{part.ref}</code>
        {part.ref && <CopyButton clip={() => textClip(part.ref!)} label={t("reportFeed.copy")} className="size-7" />}
      </div>
    );
  }

  if (kind === "html") return <HtmlFrame url={url} name={name} />;

  if (kind === "image") {
    const imageAlt = title
      ? `${title} · ${t("deliverable.version", { n: version })}`
      : t("deliverable.version", { n: version });
    return (
      <AnnotatedImage
        src={url}
        alt={imageAlt}
        annotations={imageAnnotations ?? []}
        expanded={imageExpanded}
        onExpandedChange={onImageExpandedChange}
        maxHeightClass={full ? "max-h-[28rem]" : "max-h-72"}
      />
    );
  }

  if (kind === "video") return <video className="w-full rounded-md border border-rule" controls src={url} />;
  if (kind === "audio") return <audio className="w-full" controls src={url} />;

  if (needsBytes) {
    if (bytes.isPending) return <div className="py-6 text-center text-sm text-muted">…</div>;
    if (bytes.data && formattedText !== null) {
      if (kind === "diff") return <DeliverableTextDiff text={formattedText} fileName={name} textHighlight={textHighlight} />;
      if (kind === "markdown") {
        if (textHighlight) {
          return (
            <AnnotatedDocument
              url={url}
              excerptUrl={textHighlight.excerptUrl}
              label={textHighlight.label}
              tone={textHighlight.tone}
            />
          );
        }
        return (
          <div className={cn("rounded-md border border-rule bg-lit px-4 py-3 text-sm", !full && "max-h-80 overflow-auto")}>
            <MarkdownFile text={formattedText} task={null} sourceFile={name} onFollow={onFollow ?? (() => {})} />
          </div>
        );
      }
      if (kind === "delimited") {
        return <DelimitedTable bytes={bytes.data} name={name} url={url} />;
      }
      if (textHighlight) {
        if (isProsePath(name)) {
          return (
            <AnnotatedDocument
              url={url}
              excerptUrl={textHighlight.excerptUrl}
              label={textHighlight.label}
              tone={textHighlight.tone}
            />
          );
        }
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
  changeParts,
  onFollow,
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
  changeParts?: readonly StoredPart[];
  onFollow?: (taskId: string) => void;
  toImageAnnotations?: readonly MediaAnnotation[];
  toTextHighlight?: TextHighlight | null;
}) {
  const { t } = useTranslation("reader");
  const sample = toPart ?? fromPart;
  const kind = sample ? classifyPart(sample) : "binary";
  const textComparable = isTextComparableKind(kind);
  const prose = isProsePath(sample?.path);
  const [sideBySide, setSideBySide] = useState(false);
  const [expandedSide, setExpandedSide] = useState<"from" | "to" | null>(null);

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
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold tabular-nums text-ink">
          {t("deliverable.range", { from: fromVersion, to: toVersion })}
        </span>
        {diff && textComparable && (
          <button
            type="button"
            data-compare-side-by-side=""
            aria-pressed={sideBySide}
            onClick={() => setSideBySide(prev => !prev)}
            className={cn(
              "inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-sm border px-2.5 text-xs font-medium whitespace-nowrap transition-colors narrow:min-h-11",
              sideBySide ? "border-ink bg-hover text-ink" : "border-rule text-soft hover:border-ink hover:text-ink",
            )}
          >
            <Icon name="columns" className="size-3.5" />
            <span>{t("deliverable.sideBySide")}</span>
          </button>
        )}
      </div>

      {showUnifiedDiff && labeledDiff ? (
        prose ? (
          <DocumentTextDiff text={labeledDiff} textHighlight={toTextHighlight} />
        ) : (
          <div className="min-w-0 overflow-hidden rounded-md border border-rule">
            <DeliverableTextDiff
              text={labeledDiff}
              fileName={sample?.path ?? sample?.label}
              textHighlight={toTextHighlight}
            />
          </div>
        )
      ) : (
        <div className="grid grid-cols-2 gap-3 narrow:grid-cols-1">
          {([
            ["from", fromVersion, fromPart],
            ["to", toVersion, toPart],
          ] as const).map(([side, ver, part]) => {
            const isSideExpanded = expandedSide === side;
            return (
              <div
                key={side}
                className={cn(
                  "flex min-w-0 flex-col gap-1.5 rounded-md border border-rule bg-bg/30 p-2.5",
                  isSideExpanded && "col-span-full",
                )}
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold tabular-nums text-ink">{t("deliverable.version", { n: ver })}</span>
                  {side === "to" && !fromPart && <span className="text-done">{t("deliverable.added", { n: ver })}</span>}
                  {side === "to" && !toPart && <span className="text-(--sent-back)">{t("deliverable.removed", { n: ver })}</span>}
                </div>
                {part ? (
                  <DeliverablePartView
                    id={id}
                    version={ver}
                    part={part}
                    full
                    title={title}
                    onFollow={onFollow}
                    imageAnnotations={side === "to" ? toImageAnnotations : undefined}
                    imageExpanded={isSideExpanded}
                    onImageExpandedChange={next => setExpandedSide(next ? side : null)}
                    textHighlight={side === "to" ? toTextHighlight : undefined}
                  />
                ) : (
                  <div className="py-6 text-center text-sm text-muted">—</div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {changeParts && changeParts.length > 0 && (
        <section aria-label={t("deliverable.change")} className="flex min-w-0 flex-col gap-2 border-t border-rule pt-3">
          <span className="text-xs font-medium text-muted">{t("deliverable.change")}</span>
          <div className="flex flex-col gap-2">
            {changeParts.map(cp => (
              <DeliverablePartView
                key={cp.label}
                id={id}
                version={toVersion}
                part={cp}
                full={false}
                title={title}
                onFollow={onFollow}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
