import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { z } from "zod";
import { deliverablePartPath, deliverableStoredPart } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Icon } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { decodeText } from "@/domain/text-bytes";
import { textClip } from "@/lib/clipboard";
import { useWidthBucket } from "@/lib/element-width";
import { cn } from "@/lib/utils";
import { useNarrow } from "@/state/view-store";
import {
  AnnotatedDocument,
  AnnotatedImage,
  AnnotatedText,
  type MediaAnnotation,
  type MediaCrop,
} from "./AnnotatedMedia";
import { CodeBlock } from "./CodeBlock";
import { useDeliverableBytes } from "./deliverable-data";
import {
  classifyDeliverablePart,
  fitsDeliverableSplit,
  isTextComparableKind,
  pairLook,
  rendersAsLineRows,
  type CompareBaseOptions,
  type DeliverableComparisonPart,
  type DeliverableSlideKey,
  type FocusComparison,
  type PairColumn,
  type PairContent,
  type PairMark,
  type PairTag,
} from "./deliverable-view";
import { DeliverableMediaGallery } from "./DeliverableMediaGallery";
import { ExternalLinkLine } from "./ExternalLinkLine";
import { ExpandableTaskVideo, TaskAudio } from "./TaskMedia";
import { VerdictSquare } from "./VerdictSquare";
import { UnifiedFileDiff } from "./diff/DiffPages";
import { readsAsProse, type ReadDiff } from "./diff/diff-files";
import { DelimitedTable } from "./files/DelimitedFile";
import { HtmlFrame } from "./files/HtmlFrame";
import { MarkdownFile } from "./files/MarkdownFile";
import { FileLines } from "./viewer/FileLines";
import { DiffLayoutToggle } from "./viewer/Viewer";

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

/** A picture or inline diff fills the width it is given up to this height, fitting one screen while keeping text readable. */
const PICTURE_CAP = "max-h-[min(70vh,32rem)]";

const PART_MARK_CLASS: Record<PairMark, string> = {
  changed: "bg-(--inbox-accent)",
  added: "bg-done",
  same: "ring-[1.5px] ring-inset ring-(--done)",
  removed: "bg-(--sent-back)",
};

/** The small dot that carries a comparison part's status in the strip, headings, counts and tags. */
export function PartMark({ mark }: { mark: PairMark }) {
  return <span aria-hidden="true" data-part-mark={mark} className={cn("size-1.5 flex-none rounded-full", PART_MARK_CLASS[mark])} />;
}

function PairTagView({ tag }: { tag: PairTag }) {
  const { t } = useTranslation("reader");
  if (tag.kind === "sameAs") {
    return <span className="text-micro whitespace-nowrap text-muted">{t("deliverable.sameAs", { n: tag.version })}</span>;
  }
  const mark = tag.kind === "added" ? "added" : tag.kind === "changedSince" ? "changed" : "removed";
  const tone = tag.kind === "added" ? "text-done" : tag.kind === "changedSince" ? "text-(--inbox-accent)" : "text-(--sent-back)";
  const text = tag.kind === "added"
    ? t("deliverable.added", { n: tag.version })
    : tag.kind === "changedSince"
      ? t("deliverable.changedSince", { n: tag.version })
      : t("deliverable.removed", { n: tag.version });
  return <span className={cn("inline-flex items-center gap-1.5 text-micro whitespace-nowrap", tone)}><PartMark mark={mark} />{text}</span>;
}

function AbsentBox({ content, onShowBeside }: {
  content: Extract<PairContent<StoredPart>, { kind: "absent" }>;
  onShowBeside?: () => void;
}) {
  const { t } = useTranslation("reader");
  return (
    <div data-pair-absent="" className="flex min-h-[180px] flex-col items-center justify-center gap-(--inbox-sp-2) rounded-(--inbox-r-sm) border border-dashed border-lit-line p-(--inbox-sp-4) text-center text-xs text-muted @max-[30rem]/comparison:min-h-0 @max-[30rem]/comparison:flex-row @max-[30rem]/comparison:flex-wrap @max-[30rem]/comparison:py-2.5">
      <span>{t("deliverable.absentIn", { n: content.version })}</span>
      {content.sameAs != null && (
        <span className="inline-flex items-center gap-1.5 text-muted">
          <PartMark mark="same" />
          {t("deliverable.sameAs", { n: content.sameAs })}
        </span>
      )}
      {content.showBeside != null && onShowBeside && (
        <button
          type="button"
          data-show-beside={content.showBeside}
          onClick={() => onShowBeside()}
          className="cursor-pointer text-xs text-(--inbox-accent) hover:underline"
        >
          {t("deliverable.showBeside", { n: content.showBeside })}
        </button>
      )}
    </div>
  );
}

function SamePartGrid({ id, version, parts, onOpenWholePart }: {
  id: string;
  version: number;
  parts: readonly StoredPart[];
  onOpenWholePart?: (label: string) => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const canObserve = typeof IntersectionObserver !== "undefined";
  useEffect(() => {
    if (!canObserve || !grid.current) return;
    // The reserved thumbnail boxes provide the scroll boundary. Load the visible images directly
    // and leave the rest unfetched until their boxes enter the comparison viewport.
    const observer = new IntersectionObserver(entries => {
      const labels: string[] = [];
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        labels.push((target as HTMLElement).dataset.sameImage!);
        observer.unobserve(target);
      }
      if (labels.length) setSeen(previous => new Set([...previous, ...labels]));
    });
    for (const box of grid.current.querySelectorAll("[data-same-image]")) observer.observe(box);
    return () => observer.disconnect();
  }, [canObserve, parts]);

  return (
    <div ref={grid} data-same-parts="" className="flex flex-wrap content-start gap-x-(--inbox-sp-3) gap-y-(--inbox-sp-4)">
      {parts.map(part => {
        const kind = classifyDeliverablePart(part);
        const url = deliverablePartPath(id, version, part.label);
        return (
          <figure key={part.label} data-same-part={part.label} className="m-0 flex w-[196px] max-w-full flex-col gap-(--inbox-sp-1) narrow:w-[150px]">
            <button
              type="button"
              disabled={!onOpenWholePart}
              onClick={() => onOpenWholePart?.(part.label)}
              className="block max-w-full cursor-pointer border-0 bg-transparent p-0 text-left disabled:cursor-default"
            >
              <div data-same-image={kind === "image" ? part.label : undefined}
                className="aspect-square w-full overflow-hidden rounded-(--inbox-r-sm) border border-line bg-(--bg)">
                {kind === "image" ? (
                  <img src={!canObserve || seen.has(part.label) ? url : undefined} alt={part.label}
                    className="block size-full object-contain" />
                ) : (
                  <span className="flex size-full items-center justify-center text-muted">
                    <Icon name="file" className="size-5" />
                  </span>
                )}
              </div>
            </button>
            <figcaption title={part.label} className="line-clamp-2 break-words text-micro text-muted">
              {part.label}
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}

/**
 * Shared renderer for focused change parts, reused by DeliverableFrame and DeliverableStage.
 * Multiple image/video change parts route through DeliverableMediaGallery (fixed-height box + thumbnail strip);
 * single parts or text parts stack cleanly without gallery chrome.
 */
export function DeliverableChangeStack({
  id,
  version,
  parts,
  full = false,
  titlePrefix,
  onFollow,
  onOpenPart,
  triggerPropsFor,
  textHighlight,
  showSource = false,
  split = false,
  decodedText,
  parsedDiff,
}: {
  id: string;
  version: number;
  parts: readonly StoredPart[];
  full?: boolean;
  titlePrefix: string;
  onFollow?: (taskId: string) => void;
  onOpenPart?: (slideKey: DeliverableSlideKey, from: HTMLElement | null) => void;
  triggerPropsFor?: (slideKey: DeliverableSlideKey) => Record<string, string | undefined> | undefined;
  textHighlight?: TextHighlight | null;
  showSource?: boolean;
  split?: boolean;
  decodedText?: string | null;
  parsedDiff?: ReadDiff;
}) {
  const allVisualMedia =
    parts.length > 1 &&
    parts.every(part => {
      const kind = classifyDeliverablePart(part);
      return kind === "image" || kind === "video";
    });

  if (allVisualMedia) {
    return (
      <div data-change-parts="">
        <DeliverableMediaGallery
          kind="parts"
          id={id}
          version={version}
          titlePrefix={titlePrefix}
          parts={parts}
          onOpenPart={onOpenPart}
          triggerPropsFor={triggerPropsFor}
        />
      </div>
    );
  }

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
              split={split}
              decodedText={parts.length === 1 ? decodedText : undefined}
              parsedDiff={parts.length === 1 ? parsedDiff : undefined}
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
  full = false,
  title,
  onFollow,
  imageAnnotations,
  imageCrop,
  onOpenMedia,
  mediaTriggerProps,
  proseLines,
  textHighlight,
  showSource = false,
  split = false,
  decodedText,
  parsedDiff,
}: {
  id: string;
  version: number;
  part: StoredPart;
  full?: boolean;
  title?: string;
  onFollow?: (taskId: string) => void;
  imageAnnotations?: readonly MediaAnnotation[];
  imageCrop?: MediaCrop | null;
  onOpenMedia?: (from: HTMLElement | null) => void;
  mediaTriggerProps?: Record<string, string | undefined>;
  proseLines?: boolean;
  textHighlight?: TextHighlight | null;
  showSource?: boolean;
  split?: boolean;
  decodedText?: string | null;
  parsedDiff?: ReadDiff;
}) {
  const { t } = useTranslation("reader");
  const name = part.path ?? part.label;
  const kind = classifyDeliverablePart(part);
  const url = deliverablePartPath(id, kind === "image" ? part.bound_version ?? version : version, part.label);
  const usesFileLines = full && rendersAsLineRows(part, showSource, !!textHighlight);
  const needsBytes = kind === "markdown" || kind === "delimited" || kind === "json" || kind === "diff" || kind === "text" || (kind === "html" && showSource);
  const bytes = useDeliverableBytes(url, needsBytes);

  const formattedText = useMemo(() => {
    if (!bytes.data) return null;
    const text = decodedText === undefined ? decodeText(bytes.data) : decodedText;
    if (text === null) return null;
    if (kind === "json") {
      try {
        return JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        return text;
      }
    }
    return text;
  }, [bytes.data, decodedText, kind]);

  if (part.kind !== "file") {
    const href = part.kind === "commit" ? null : part.ref;
    if (href && /^https?:\/\//i.test(href)) {
      return <ExternalLinkLine href={href} />;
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
      <ExpandableTaskVideo
        src={url}
        label={videoAlt}
        className={cn("block max-w-full rounded-(--inbox-r-md) border border-line object-contain", PICTURE_CAP)}
        onExpand={onOpenMedia}
        triggerProps={mediaTriggerProps}
      />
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
      if (kind === "diff") {
        return (
          <UnifiedFileDiff
            diff={formattedText}
            parsedDiff={parsedDiff}
            fileName={name}
            split={split}
            showSource={showSource}
            full={full}
            textHighlight={textHighlight}
            onFollow={onFollow}
          />
        );
      }
      if ((proseLines || textHighlight) && readsAsProse(name)) {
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
  pair,
  summary,
  fileUnchanged,
  unchangedParts = [],
  onOpenWholePart,
  focusComparisons = [],
  compareWhole,
  preferWholeCompare = false,
  compareBaseOptions,
  onCompareBaseChange,
  showSource = false,
  split,
  full = true,
  onFollow,
  onCompareWholeChange,
  onOpenPart,
  triggerPropsFor,
  fromImageAnnotations,
  fromTextHighlight,
  toImageAnnotations,
  toTextHighlight,
  fromVerdictBadge,
  toVerdictBadge,
  fromNote,
}: {
  id: string;
  title?: string;
  fromVersion: number;
  toVersion: number;
  pair: DeliverableComparisonPart<StoredPart>;
  summary?: { changed: number; added: number; removed: number; unchanged: number } | null;
  fileUnchanged?: boolean;
  unchangedParts?: readonly StoredPart[];
  onOpenWholePart?: (label: string) => void;
  focusComparisons?: readonly FocusComparison<StoredPart>[];
  compareWhole?: boolean;
  preferWholeCompare?: boolean;
  compareBaseOptions?: CompareBaseOptions | null;
  onCompareBaseChange?: (baseVersion: number) => void;
  showSource?: boolean;
  /** Controlled split state (managed by DeliverableStage's top bar); omitted in inline frames. */
  split?: boolean;
  full?: boolean;
  onFollow?: (taskId: string) => void;
  onCompareWholeChange?: (showWhole: boolean) => void;
  onOpenPart?: (slideKey: DeliverableSlideKey, from: HTMLElement | null) => void;
  triggerPropsFor?: (slideKey: DeliverableSlideKey) => Record<string, string | undefined> | undefined;
  fromImageAnnotations?: readonly MediaAnnotation[];
  fromTextHighlight?: TextHighlight | null;
  toImageAnnotations?: readonly MediaAnnotation[];
  toTextHighlight?: TextHighlight | null;
  fromVerdictBadge?: "ng" | "ok";
  toVerdictBadge?: "ng" | "ok";
  fromNote?: string | null;
}) {
  const { t } = useTranslation("reader");
  const narrow = useNarrow();
  const { from: fromPart, to: toPart, diff } = pair;
  const sample = toPart ?? fromPart;
  const kind = sample ? classifyDeliverablePart(sample) : "binary";
  const textComparable = isTextComparableKind(kind);
  const [localSplit, setLocalSplit] = useState(false);
  const [besideLabel, setBesideLabel] = useState<string | null>(null);
  const splitControlled = split !== undefined;
  const showWhole = compareWhole ?? preferWholeCompare;
  const showNoFileChanges = !!fileUnchanged;
  const showBeside = besideLabel === pair.label;
  const look = pairLook(pair, fromVersion, toVersion, { showBeside });

  const hasFocus = focusComparisons.length > 0;
  const hasWhole = !!(fromPart || toPart);
  const usingFocus = hasFocus && !showWhole;
  const showUnifiedDiff = pair.status === "changed" && !!diff && textComparable;
  const frame = useRef<HTMLDivElement>(null);
  const localSplitAvailable = !splitControlled && !narrow && showUnifiedDiff;
  const splitFits = useWidthBucket(frame, fitsDeliverableSplit, { active: localSplitAvailable });
  const canToggleSplit = localSplitAvailable && splitFits;
  const effectiveSplit = split ?? (canToggleSplit && localSplit);
  const labeledDiff = useMemo(() => {
    if (!diff) return null;
    const targetPath = sample?.path ?? sample?.label;
    if (!targetPath) return diff;
    return diff
      .replace(/^--- (?:a\/)?before\b/m, `--- ${targetPath}`)
      .replace(/^\+\+\+ (?:b\/)?after\b/m, `+++ ${targetPath}`);
  }, [diff, sample?.path, sample?.label]);

  const showQuickBaseButtons =
    !!compareBaseOptions &&
    !!onCompareBaseChange &&
    compareBaseOptions.previous !== compareBaseOptions.initial;
  const showBaseSelect =
    !!compareBaseOptions &&
    !!onCompareBaseChange &&
    (compareBaseOptions.all.length > 2 || !showQuickBaseButtons);

  const renderColumn = (side: "from" | "to", column: PairColumn<StoredPart>, verdictBadge?: "ng" | "ok") => {
    const content = column.content;
    const part = content.kind === "part" ? content.part : null;
    const partVersion = content.kind === "part" ? content.version : column.version;
    const partKind = part ? classifyDeliverablePart(part) : null;
    const earlier = side === "from" && look.leftEarlier;
    const useCard = !!part && partKind !== "image";
    const slideKey = side === "to" && look.single ? `compare:to:${part?.label ?? ""}` : `compare:${side}:${part?.label ?? ""}`;
    return (
      <div
        key={side}
        className={cn(
          "flex min-w-0 flex-col gap-(--inbox-sp-1)",
          // A picture has its own frame; a second box around it only takes width from it.
          useCard && "rounded-(--inbox-r-sm) border border-line bg-(--inbox-fill) p-(--inbox-sp-3)",
        )}
      >
        <div className="flex min-h-[18px] flex-wrap items-center gap-x-(--inbox-sp-2) gap-y-(--inbox-sp-1)">
          {verdictBadge ? (
            <span
              className={cn(
                "inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold",
                verdictBadge === "ng" ? "text-(--sent-back)" : "text-done",
              )}
            >
              <VerdictSquare kind={verdictBadge} />
              <span>{t(verdictBadge === "ng" ? "deliverable.verdictNg" : "deliverable.verdictOk")}</span>
            </span>
          ) : null}
          <span className={cn(
            "inline-flex items-baseline gap-x-(--inbox-sp-2) text-micro font-medium tabular-nums",
            verdictBadge ? "ms-auto text-muted" : side === "to" ? "text-ink" : "text-muted",
          )}>
            <span>{t("deliverable.version", { n: column.version })}</span>
            {column.note?.kind === "absentIn" && (
              <span className="font-normal text-muted">{t("deliverable.absentIn", { n: column.note.version })}</span>
            )}
          </span>
          {!verdictBadge && column.tag && <PairTagView tag={column.tag} />}
        </div>
        {content.kind === "part" ? (
          <DeliverablePartView
            id={id}
            version={partVersion}
            part={content.part}
            full={full}
            title={title}
            onFollow={onFollow}
            imageAnnotations={side === "to" ? toImageAnnotations : earlier ? undefined : fromImageAnnotations}
            onOpenMedia={onOpenPart ? from => onOpenPart(slideKey, from) : undefined}
            mediaTriggerProps={triggerPropsFor?.(slideKey)}
            proseLines={!!(fromTextHighlight || toTextHighlight)}
            textHighlight={side === "to" ? toTextHighlight : earlier ? undefined : fromTextHighlight}
            showSource={showSource}
          />
        ) : content.kind === "absent" ? (
          <AbsentBox content={content} onShowBeside={content.showBeside != null ? () => setBesideLabel(pair.label) : undefined} />
        ) : null}
        {side === "from" && fromNote && (
          <p className="m-0 mt-1 rounded-r-(--inbox-r-sm) border-l-2 border-(--sent-back) bg-verdict-ng-wash px-2.5 py-1.5 text-xs text-ink">
            {fromNote}
          </p>
        )}
      </div>
    );
  };

  return (
    <div ref={frame} className="@container/comparison flex min-w-0 flex-col gap-(--inbox-sp-3)">
      <div className="flex flex-wrap items-center gap-x-(--inbox-sp-2) gap-y-(--inbox-sp-1)">
        <span data-compare-range="" className="text-xs font-medium tabular-nums text-muted">
          {t("deliverable.range", { from: fromVersion, to: toVersion })}
        </span>

        {summary && (showNoFileChanges ? (
          <span data-no-file-changes="" className="inline-flex h-[22px] items-center rounded-full bg-(--inbox-fill) px-(--inbox-sp-2) text-xs text-muted">
            {t("deliverable.noFileChanges")}
          </span>
        ) : (
          <span data-compare-counts="" className="inline-flex flex-wrap items-center gap-x-(--inbox-sp-3) gap-y-(--inbox-sp-1) text-xs tabular-nums text-muted">
            {summary.changed > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <PartMark mark="changed" />
                {t("deliverable.countChanged", { count: summary.changed })}
              </span>
            )}
            {summary.added > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <PartMark mark="added" />
                {t("deliverable.countAdded", { count: summary.added })}
              </span>
            )}
            {summary.removed > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <PartMark mark="removed" />
                {t("deliverable.countRemoved", { count: summary.removed })}
              </span>
            )}
            {summary.unchanged > 0 && <span>{t("deliverable.countUnchanged", { count: summary.unchanged })}</span>}
          </span>
        ))}

        {compareBaseOptions && onCompareBaseChange && (
          <div
            role="group"
            aria-label={t("deliverable.compareAgainst")}
            data-compare-base-controls=""
            className="flex flex-wrap items-center gap-1"
          >
            {showQuickBaseButtons && (
              <>
                <Button
                  type="button"
                  variant="quiet"
                  data-stage-toggle=""
                  data-compare-base-previous=""
                  aria-pressed={fromVersion === compareBaseOptions.previous}
                  onClick={() => onCompareBaseChange(compareBaseOptions.previous)}
                  className="h-(--inbox-ctrl-sm-h) min-h-(--inbox-ctrl-sm-h) px-(--inbox-sp-2) text-xs whitespace-nowrap"
                >
                  {t("deliverable.comparePrevious", { n: compareBaseOptions.previous })}
                </Button>
                <Button
                  type="button"
                  variant="quiet"
                  data-stage-toggle=""
                  data-compare-base-initial=""
                  aria-pressed={fromVersion === compareBaseOptions.initial}
                  onClick={() => onCompareBaseChange(compareBaseOptions.initial)}
                  className="h-(--inbox-ctrl-sm-h) min-h-(--inbox-ctrl-sm-h) px-(--inbox-sp-2) text-xs whitespace-nowrap"
                >
                  {t("deliverable.compareInitial")}
                </Button>
              </>
            )}
            {showBaseSelect && (
              <select
                data-compare-base-select=""
                aria-label={t("deliverable.compareAgainst")}
                value={fromVersion}
                onChange={event => onCompareBaseChange(Number(event.target.value))}
                className="h-(--inbox-ctrl-sm-h) cursor-pointer rounded-(--inbox-r-sm) border border-line bg-lit px-1.5 text-xs tabular-nums text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink"
              >
                {compareBaseOptions.all.map(ver => (
                  <option key={ver} value={ver}>
                    {t("deliverable.version", { n: ver })}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}

        <div className="ms-auto flex items-center gap-(--inbox-sp-1)">
          {canToggleSplit && (
            <DiffLayoutToggle
              split={localSplit}
              onChange={setLocalSplit}
              variant="stage"
              dataTestAttr="data-compare-split-toggle"
            />
          )}
          {hasFocus && hasWhole && (
            <Button
              type="button"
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
      </div>

      {showNoFileChanges ? (
        <SamePartGrid
          key={`${id}@${toVersion}`}
          id={id}
          version={toVersion}
          parts={unchangedParts}
          onOpenWholePart={onOpenWholePart}
        />
      ) : showUnifiedDiff && labeledDiff ? (
        <UnifiedFileDiff
          diff={labeledDiff}
          fileName={sample?.path ?? sample?.label}
          split={effectiveSplit}
          showSource={showSource}
          full={full}
          textHighlight={toTextHighlight}
          onFollow={onFollow}
        />
      ) : look.single ? (
        <div data-pair-single="" className="flex min-w-0 flex-col gap-(--inbox-sp-1)">
          {look.right && renderColumn("to", look.right, toVerdictBadge)}
        </div>
      ) : usingFocus ? (
        <div data-focus-compare="">
          {focusComparisons.length > 1 ? (
            <DeliverableMediaGallery
              kind="focus"
              id={id}
              fromVersion={fromVersion}
              toVersion={toVersion}
              titlePrefix={title}
              comparisons={focusComparisons}
              onOpenPart={onOpenPart}
              triggerPropsFor={triggerPropsFor}
            />
          ) : (() => {
            const fc = focusComparisons[0]!;
            return (
              <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-(--inbox-sp-3) @max-[30rem]/comparison:grid-cols-1">
                {([
                  ["from", fromVersion, fc.fromPart, fc.crop],
                  ["to", toVersion, fc.toPart, null],
                ] as const).map(([side, ver, part, crop]) => {
                  const slideKey = `focus:${fc.label}:${side}`;
                  return (
                    <div key={side} className="flex min-w-0 flex-col gap-(--inbox-sp-1)">
                      <span className={cn("text-micro font-medium tabular-nums", side === "to" ? "text-ink" : "text-muted")}>
                        {t("deliverable.version", { n: ver })}
                      </span>
                      <DeliverablePartView
                        id={id}
                        version={ver}
                        part={part}
                        full
                        title={title}
                        onFollow={onFollow}
                        imageCrop={crop}
                        onOpenMedia={onOpenPart ? from => onOpenPart(slideKey, from) : undefined}
                        mediaTriggerProps={triggerPropsFor?.(slideKey)}
                      />
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>
      ) : (
        // In a narrow column text stacks, and so do wide pictures, which side by side would be too small to read; tall
        // pictures (phone screens) stay side by side, so both versions are seen at once.
        <div className={cn("grid grid-cols-[repeat(2,minmax(0,1fr))] gap-(--inbox-sp-3)", kind === "image"
          ? "@max-[30rem]/comparison:has-[[data-picture=wide]]:grid-cols-1"
          : "@max-[30rem]/comparison:grid-cols-1")}>
          {look.left && renderColumn("from", look.left, fromVerdictBadge)}
          {look.right && renderColumn("to", look.right, toVerdictBadge)}
        </div>
      )}
    </div>
  );
}
