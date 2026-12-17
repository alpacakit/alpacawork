import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { z } from "zod";
import { deliverablePartPath, deliverableStoredPart } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Icon } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { decodeText } from "@/domain/text-bytes";
import { textClip } from "@/lib/clipboard";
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
  isTextComparableKind,
  rendersAsLineRows,
  type CompareBaseOptions,
  type DeliverableSlideKey,
  type FocusComparison,
} from "./deliverable-view";
import { DeliverableMediaGallery } from "./DeliverableMediaGallery";
import { ExpandableTaskVideo, TaskAudio } from "./TaskMedia";
import { VerdictSquare } from "./VerdictSquare";
import { UnifiedFileDiff } from "./diff/DiffPages";
import { readsAsProse } from "./diff/diff-files";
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

/**
 * Shared renderer for focused change parts, reused by DeliverableFrame and DeliverableStage.
 * Multiple image/video change parts route through DeliverableMediaGallery (fixed-height box + thumbnail strip);
 * single parts or text parts stack cleanly without gallery chrome.
 */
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
  const name = part.path ?? part.label;
  const kind = classifyDeliverablePart(part);
  const url = deliverablePartPath(id, version, part.label);
  const usesFileLines = full && rendersAsLineRows(part, showSource, !!textHighlight);
  const needsBytes = kind === "markdown" || kind === "delimited" || kind === "json" || kind === "diff" || kind === "text" || (kind === "html" && showSource);
  const bytes = useDeliverableBytes(url, needsBytes);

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
            fileName={name}
            split={false}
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
  fromPart,
  toPart,
  diff,
  focusComparisons = [],
  compareWhole,
  preferWholeCompare = false,
  compareBaseOptions,
  onCompareBaseChange,
  showSource = false,
  split,
  onSplitChange,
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
  fromPart: StoredPart | null;
  toPart: StoredPart | null;
  diff: string | null;
  focusComparisons?: readonly FocusComparison<StoredPart>[];
  compareWhole?: boolean;
  preferWholeCompare?: boolean;
  compareBaseOptions?: CompareBaseOptions | null;
  onCompareBaseChange?: (baseVersion: number) => void;
  showSource?: boolean;
  /** Controlled split state (managed by DeliverableStage's top bar); omitted in inline frames. */
  split?: boolean;
  onSplitChange?: (split: boolean) => void;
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
  const sample = toPart ?? fromPart;
  const kind = sample ? classifyDeliverablePart(sample) : "binary";
  const textComparable = isTextComparableKind(kind);
  const [localSplit, setLocalSplit] = useState(false);
  const splitControlled = split !== undefined;
  const effectiveSplit = !narrow && (splitControlled ? split : localSplit);
  const showWhole = compareWhole ?? preferWholeCompare;

  const hasFocus = focusComparisons.length > 0;
  const hasWhole = !!(fromPart || toPart);
  const usingFocus = hasFocus && !showWhole;
  const showUnifiedDiff = !!diff && textComparable;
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

  return (
    <div className="@container/comparison flex min-w-0 flex-col gap-(--inbox-sp-3)">
      <div className="flex flex-wrap items-center gap-x-(--inbox-sp-2) gap-y-(--inbox-sp-1)">
        <span data-compare-range="" className="text-xs font-medium tabular-nums text-muted">
          {t("deliverable.range", { from: fromVersion, to: toVersion })}
        </span>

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
          {!splitControlled && !narrow && showUnifiedDiff && (
            <DiffLayoutToggle
              split={localSplit}
              onChange={next => {
                setLocalSplit(next);
                onSplitChange?.(next);
              }}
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

      {showUnifiedDiff && labeledDiff ? (
        <UnifiedFileDiff
          diff={labeledDiff}
          fileName={sample?.path ?? sample?.label}
          split={effectiveSplit}
          showSource={showSource}
          full={full}
          textHighlight={toTextHighlight}
          onFollow={onFollow}
        />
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
          {([
            ["from", fromVersion, fromPart, fromVerdictBadge],
            ["to", toVersion, toPart, toVerdictBadge],
          ] as const).map(([side, ver, part, verdictBadge]) => {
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
                  <span
                    className={cn(
                      "text-micro font-medium tabular-nums",
                      verdictBadge ? "ms-auto text-muted" : side === "to" ? "text-ink" : "text-muted",
                    )}
                  >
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
                    showSource={showSource}
                  />
                ) : (
                  <p className="m-0 py-(--inbox-sp-4) text-center text-xs text-muted">—</p>
                )}
                {side === "from" && fromNote && (
                  <p className="m-0 mt-1 rounded-r-(--inbox-r-sm) border-l-2 border-(--sent-back) bg-verdict-ng-wash px-2.5 py-1.5 text-xs text-ink">
                    {fromNote}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
