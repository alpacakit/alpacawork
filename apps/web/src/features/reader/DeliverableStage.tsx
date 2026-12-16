import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { deliverablePartPath } from "@alpacawork/contract";
import { BackButton } from "@/components/ui/back-button";
import { Button } from "@/components/ui/button";
import { DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { originalUrl } from "@/data/task-file-url";
import { baseName } from "@/domain/task-files";
import { decodeText } from "@/domain/text-bytes";
import { formatLogTime } from "@/domain/time";
import type { DeliverableMode, DeliverableViewerTarget } from "@/domain/viewer-target";
import { bringIntoRow, useScrollMore } from "@/lib/scroll-more";
import { cn } from "@/lib/utils";
import { useNarrow } from "@/state/view-store";
import { openInboxCheck } from "../inbox/state";
import { useDeliverableBytes, useDeliverableFrameState, useDeliverableReviews } from "./deliverable-data";
import {
  isDeliverableTextPart,
  rendersAsLineRows,
  resolveDeliverableMediaSlides,
  supportsSourceToggle,
  type DeliverableSlideKey,
} from "./deliverable-view";
import { DeliverableModeToggle } from "./DeliverableModeToggle";
import { DeliverableChangeStack, DeliverablePartCompare, DeliverablePartView } from "./DeliverablePartView";
import { DeliverableRestartAction } from "./DeliverableRestartAction";
import { useImageViewer } from "./ImageSlider";
import { ProductionMeta } from "./ProductionMeta";
import { COLUMN, looksWide, STAGE_HISTORY_SPLIT } from "./reading-column";
import { pauseTaskMedia } from "./TaskMedia";
import { VerdictSquare } from "./VerdictSquare";
import { VersionJournal, type HistoryFilter } from "./VersionJournal";
import { HeadTakes, type Takes } from "./viewer/Viewer";

/**
 * Center-tab deliverable stage: displays the latest or selected version wide,
 * with inline version history rail/drawer, comparison, restart action, and
 * version-level NG annotations sourced from readDeliverableChecks (single Owner).
 */
export function DeliverableStage({
  target,
  onFollow,
  presentation = "pane",
  onClose,
}: {
  target: DeliverableViewerTarget;
  onFollow?: (taskId: string) => void;
  /** `sheet` uses the full-screen phone sheet header with Back/Close; `pane` uses the center-pane header. */
  presentation?: "pane" | "sheet";
  onClose?: () => void;
}) {
  const { t, i18n } = useTranslation("reader");
  const { t: tCommon } = useTranslation();
  const narrow = useNarrow();
  const inSheet = presentation === "sheet";
  const { open: openViewer, viewer } = useImageViewer();
  const id = target.id;

  const [version, setVersion] = useState<number | undefined>(target.version);
  const [modeOverride, setModeOverride] = useState<DeliverableMode | undefined>(target.mode);
  const [label, setLabel] = useState<string | undefined>(target.part);
  const [compareWhole, setCompareWhole] = useState<boolean | undefined>(undefined);
  const [journal, setJournal] = useState<boolean>(!!target.history);
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>("all");
  const [metadata, setMetadata] = useState(false);
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    setHistoryFilter("all");
  }, [target.id]);

  useEffect(() => {
    setVersion(target.version);
    setModeOverride(target.mode);
    setJournal(!!target.history);
    setLabel(target.part);
  }, [target.id, target.version, target.mode, target.history, target.part]);

  const frame = useDeliverableFrameState({
    id,
    version,
    requestedMode: modeOverride,
    label,
    retainPrevious: true,
  });
  const {
    read,
    comparison,
    data,
    current,
    run,
    base,
    mode,
    availableModes,
    changeParts,
    visibleChangeParts,
    focusComparisons,
    preferWholeCompare,
    annotationsFor,
    isComparing,
    options,
    selected,
    part,
    pair,
    taskId,
    tokens,
  } = frame;

  const { review, previous } = useDeliverableReviews(id, current?.number, {
    base: isComparing ? base : undefined,
  });
  const { ngVerdicts, textHighlight: versionTextHighlight } = review;

  useEffect(() => {
    setShowSource(false);
    setCompareWhole(undefined);
  }, [id, current?.number, base, selected, mode]);

  const activeFilePart = isComparing
    ? null
    : mode === "change" && visibleChangeParts.length > 0
      ? visibleChangeParts.length === 1 && visibleChangeParts[0]!.kind === "file"
        ? visibleChangeParts[0]!
        : null
      : part?.kind === "file"
        ? part
        : null;
  const canToggleSource = !!activeFilePart && supportsSourceToggle(activeFilePart);
  const activePartUrl = current && activeFilePart ? deliverablePartPath(id, current.number, activeFilePart.label) : "";
  const activePartBytes = useDeliverableBytes(activePartUrl, !!activePartUrl && !!activeFilePart && isDeliverableTextPart(activeFilePart));
  const activePartText = useMemo(
    () => (activePartBytes.data ? decodeText(activePartBytes.data) : null),
    [activePartBytes.data],
  );
  const takes = useMemo<Takes>(
    () => ({
      text: activePartText,
      save: activePartUrl && activeFilePart
        ? { href: originalUrl(activePartUrl), name: baseName(activeFilePart.path ?? activeFilePart.label) }
        : null,
    }),
    [activePartText, activePartUrl, activeFilePart],
  );

  const sheetFallbackHead = inSheet ? (
    <header className="flex-none border-b border-line bg-lit px-(--inbox-sp-3) py-1">
      <div className="flex min-h-11 items-center gap-1">
        <BackButton data-deliverable-back="" label={t("readerHeader.back")} onClick={onClose} className="-ms-1.5" />
        <DialogTitle className="m-0 min-w-0 flex-1 truncate text-sm font-semibold text-ink">{id}</DialogTitle>
        <Button
          variant="ghost"
          size="bar"
          data-deliverable-close=""
          aria-label={tCommon("dialog.close")}
          title={tCommon("dialog.close")}
          className="-me-2 active:bg-press"
          onClick={onClose}
        >
          <Icon name="close" />
        </Button>
      </div>
    </header>
  ) : null;

  if (read.isPending && !data) {
    return (
      <div data-deliverable-stage={id} className="flex min-h-0 flex-1 flex-col bg-lit text-ink">
        {sheetFallbackHead}
        <div className="flex min-h-0 flex-1 flex-col p-(--inbox-sp-4)">
          <RegionSkeleton shape="text" />
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div data-deliverable-stage={id} className="flex min-h-0 flex-1 flex-col bg-lit text-ink">
        {sheetFallbackHead}
        <div className="flex min-h-0 flex-1 flex-col p-(--inbox-sp-4)">
          <ReadFailure error={read.error} what={read.error ? undefined : id} retry={() => read.refetch()} size="region" />
        </div>
      </div>
    );
  }

  const isPast = !!current && data.latest !== null && current.number !== data.latest;
  const hasMultipleVersions = (data.latest ?? 0) > 1;
  const useDesktopSplit = !narrow;
  const partPath = part?.kind === "file" ? part.path ?? part.label : null;
  const showsLineRows = !!activeFilePart && rendersAsLineRows(activeFilePart, showSource, !!versionTextHighlight);
  const wide = isComparing || showsLineRows || looksWide(partPath);
  // Hide the part strip when change mode already stacks every change part in view.
  const showPartStrip = options.length > 1 && !(mode === "change" && visibleChangeParts.length === changeParts.length);

  const sourceToggle = canToggleSource ? (
    <div
      role="group"
      aria-label={t("viewer.sourceGroup")}
      data-deliverable-source-toggle=""
      className="flex shrink-0 items-center gap-(--inbox-gap-seg)"
    >
      {([
        { source: false, icon: "preview", label: t("viewer.rendered") },
        { source: true, icon: "code", label: t("viewer.source") },
      ] as const).map(({ source, icon, label: optionLabel }) => (
        <button
          key={icon}
          type="button"
          data-stage-toggle=""
          aria-label={optionLabel}
          aria-pressed={showSource === source}
          title={optionLabel}
          onClick={() => setShowSource(source)}
          className="inline-flex size-(--inbox-ctrl-sm-h) shrink-0 cursor-pointer items-center justify-center rounded-(--inbox-r-sm) text-muted"
        >
          <Icon name={icon} className="size-4" />
        </button>
      ))}
    </div>
  ) : null;

  const historyButton = hasMultipleVersions ? (
    <Button
      variant="quiet"
      data-stage-toggle=""
      data-history-toggle=""
      aria-expanded={journal}
      onClick={() => setJournal(prev => !prev)}
      className="h-(--inbox-ctrl-sm-h) min-h-(--inbox-ctrl-sm-h) shrink-0 gap-1.5 px-(--inbox-sp-2) text-xs whitespace-nowrap"
    >
      <Icon name="history" className="size-3.5" />
      <span>{t("deliverable.history")}</span>
      <span className="tabular-nums text-muted">{data.latest}</span>
    </Button>
  ) : null;

  const infoButton = current ? (
    <button
      type="button"
      data-inbox-icon-button=""
      data-stage-toggle=""
      data-production-toggle=""
      aria-pressed={metadata}
      aria-expanded={metadata}
      aria-label={t("deliverable.production")}
      title={t("deliverable.production")}
      onClick={() => setMetadata(prev => !prev)}
      className="inline-flex size-(--inbox-ctrl-sm-h) shrink-0 cursor-pointer items-center justify-center rounded-(--inbox-r-sm) text-muted transition-colors duration-(--inbox-dur) ease-(--inbox-ease-out) hover:bg-hover hover:text-ink"
    >
      <Icon name="info" className="size-4" />
    </button>
  ) : null;

  const stageSlides = current
    ? resolveDeliverableMediaSlides({
        id,
        version: current.number,
        base,
        title: data.deliverable.name,
        view: frame,
        scope: "stage",
        compareWhole: compareWhole ?? preferWholeCompare,
        formatVersion: n => t("deliverable.version", { n }),
        currentNgAnnotations: review.annotationsForLabel,
        previousNgAnnotations: previous.annotationsForLabel,
      })
    : [];

  const openStageSlide = (slideKey: DeliverableSlideKey, from: HTMLElement | null) => {
    if (!current) return;
    const active = stageSlides.findIndex(slide => slide.key === slideKey);
    if (active < 0) return;
    pauseTaskMedia();
    openViewer(
      from,
      stageSlides.map((slide, index) => ({
        id: `${id}@${current.number}:${index}`,
        path: slide.path,
        src: slide.src,
        alt: slide.alt,
        ...(slide.annotations ? { annotations: slide.annotations } : {}),
      })),
      active,
    );
  };

  return (
    <div data-deliverable-stage={id} data-deliverable-view={mode} className="flex min-h-0 flex-1 flex-col bg-lit text-ink">
      {/* Header stays full pane width (reading-column.ts) so controls never shift when toggling compare, rail, or parts. */}
      <header className={cn("flex-none border-b border-line bg-lit", inSheet ? "px-(--inbox-sp-3) py-1" : "px-(--inbox-pad-read) py-2.5 narrow:px-(--inbox-sp-3)")}>
        {inSheet ? (
          <>
            <div className="flex min-h-11 items-center gap-1">
              <BackButton data-deliverable-back="" label={t("readerHeader.back")} onClick={onClose} className="-ms-1.5" />
              <DialogTitle className="m-0 min-w-0 flex-1 truncate text-sm font-semibold text-ink">
                {data.deliverable.name}
              </DialogTitle>
              <HeadTakes takes={takes} words={false} />
              <Button
                variant="ghost"
                size="bar"
                data-deliverable-close=""
                aria-label={tCommon("dialog.close")}
                title={tCommon("dialog.close")}
                className="-me-2 active:bg-press"
                onClick={onClose}
              >
                <Icon name="close" />
              </Button>
            </div>
            {current && (
              <div className="flex flex-wrap items-center gap-x-(--inbox-sp-2) gap-y-(--inbox-sp-1) pb-1 text-xs">
                <span className="inline-flex items-baseline gap-1">
                  <strong className="font-semibold tabular-nums text-ink">
                    {t("deliverable.version", { n: current.number })}
                  </strong>
                  {hasMultipleVersions && data.latest !== null && (
                    <span className="tabular-nums text-muted">/ {data.latest}</span>
                  )}
                </span>
                <div className="ms-auto flex flex-wrap items-center gap-(--inbox-sp-1)">
                  <DeliverableModeToggle
                    availableModes={availableModes}
                    mode={mode}
                    onSelect={setModeOverride}
                  />
                  {sourceToggle}
                  {historyButton}
                  {infoButton}
                </div>
                {isPast && (
                  <div className="flex w-full flex-wrap items-center gap-2 pt-0.5">
                    <Button
                      variant="ref"
                      className="min-h-11 px-1.5 text-xs"
                      onClick={() => {
                        setVersion(undefined);
                        setModeOverride(undefined);
                      }}
                    >
                      {t("deliverable.latest", { n: data.latest })}
                    </Button>
                    {taskId && (
                      <DeliverableRestartAction
                        taskId={taskId}
                        deliverableId={id}
                        deliverableName={data.deliverable.name}
                        version={current.number}
                        latest={data.latest}
                        parts={data.parts}
                      />
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="flex min-h-8 flex-wrap items-center gap-x-(--inbox-sp-2) gap-y-(--inbox-sp-2)">
              {/* Keep room for the title while allowing desktop center columns to sit title and controls on one clean row. */}
              <h2 className="m-0 min-w-[min(8rem,100%)] flex-1 truncate text-base font-semibold text-ink narrow:text-sm">
                {data.deliverable.name}
              </h2>
              <div className="flex shrink-0 flex-wrap items-center gap-(--inbox-sp-1)">
                <DeliverableModeToggle
                  availableModes={availableModes}
                  mode={mode}
                  onSelect={setModeOverride}
                />
                {sourceToggle}
                <HeadTakes takes={takes} words={!narrow} />
                {historyButton}
                {infoButton}
              </div>
            </div>

            {/* Version & restart strip */}
            {current && (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs">
                <span className="inline-flex items-baseline gap-1.5">
                  <strong className="text-sm font-semibold tabular-nums text-ink">
                    {t("deliverable.version", { n: current.number })}
                  </strong>
                  {hasMultipleVersions && data.latest !== null && (
                    <span className="tabular-nums text-muted">/ {data.latest}</span>
                  )}
                  <time className="ml-1 tabular-nums text-muted" dateTime={current.created_at}>
                    {formatLogTime(current.created_at, i18n.language)}
                  </time>
                </span>

                {isPast && (
                  <Button
                    variant="ref"
                    className="min-h-(--inbox-ctrl-h) px-1.5 text-xs narrow:min-h-11"
                    onClick={() => {
                      setVersion(undefined);
                      setModeOverride(undefined);
                    }}
                  >
                    {t("deliverable.latest", { n: data.latest })}
                  </Button>
                )}

                {taskId && isPast && (
                  <span className="ml-auto narrow:ml-0 narrow:w-full">
                    <DeliverableRestartAction
                      taskId={taskId}
                      deliverableId={id}
                      deliverableName={data.deliverable.name}
                      version={current.number}
                      latest={data.latest}
                      parts={data.parts}
                    />
                  </span>
                )}
              </div>
            )}
          </>
        )}
      </header>

      {/* Content area: desktop split rail + stage, mobile single scroll */}
      <div
        className={cn(
          "min-h-0 flex-1",
          useDesktopSplit
            ? cn("grid overflow-hidden", journal ? STAGE_HISTORY_SPLIT : "grid-cols-1")
            : "overflow-y-auto",
        )}
      >
        {journal && current && (
          <VersionJournal
            id={id}
            task={taskId}
            selected={current.number}
            filter={historyFilter}
            onFilterChange={setHistoryFilter}
            layout={useDesktopSplit ? "rail" : "inline"}
            onSelect={n => {
              setVersion(n);
              setLabel(undefined);
              setModeOverride(undefined);
              if (narrow) setJournal(false);
            }}
          />
        )}

        <div className={cn("min-w-0 px-(--inbox-pad-read) py-(--inbox-sp-4) narrow:p-(--inbox-sp-3)", useDesktopSplit && "h-full overflow-y-auto")}>
          {showPartStrip && <PartStrip options={options} selected={selected} onPick={setLabel} />}
          <div data-reading-column={wide ? "wide" : ""} className={cn(!wide && COLUMN.body)}>
          {metadata && current && (
            <ProductionMeta run={run} source={current.source} tokens={tokens} className="mb-(--inbox-sp-3)" />
          )}

          {current?.change && (
            <p className="mt-0 mb-(--inbox-sp-3) text-sm font-medium text-ink">{current.change}</p>
          )}

          {/* Version-level NG reason callout: single clickable banner without internal check IDs */}
          {ngVerdicts.length > 0 && (
            <div data-version-ng-callout="" className="mb-(--inbox-sp-3) flex flex-col gap-(--inbox-sp-2)">
              {ngVerdicts.map(v => (
                <button
                  key={`${v.item}-${v.seq}`}
                  type="button"
                  data-version-verdict={`${v.item}:ng`}
                  onClick={() => openInboxCheck(v.task, v.item, v.seq)}
                  className="flex w-full cursor-pointer flex-col gap-(--inbox-sp-1) rounded-r-(--inbox-r-md) border border-transparent border-l-2 border-l-(--sent-back) bg-verdict-ng-wash px-(--inbox-sp-3) py-(--inbox-sp-2) text-left text-xs transition-colors duration-(--inbox-dur) ease-(--inbox-ease-out) hover:border-verdict-ng-line hover:bg-verdict-ng-wash-hover"
                >
                  <span className="flex w-full items-center gap-1.5 font-semibold text-(--sent-back)">
                    <VerdictSquare kind="ng" />
                    <span className="min-w-0 flex-1 truncate text-ink">{v.text}</span>
                    <Icon name="right" className="size-3.5 shrink-0 text-muted" />
                  </span>
                  {v.note && <span className="text-sm font-normal text-ink">{v.note}</span>}
                </button>
              ))}
            </div>
          )}

          {isComparing && current && base && pair ? (
            <DeliverablePartCompare
              id={id}
              title={data.deliverable.name}
              fromVersion={base}
              toVersion={current.number}
              fromPart={pair.from}
              toPart={pair.to}
              diff={pair.diff}
              focusComparisons={focusComparisons}
              compareWhole={compareWhole ?? preferWholeCompare}
              preferWholeCompare={preferWholeCompare}
              full
              onFollow={onFollow}
              onCompareWholeChange={setCompareWhole}
              onOpenPart={openStageSlide}
              fromImageAnnotations={annotationsFor(pair.from, previous.annotationsForLabel, { includeChangeMarks: false })}
              fromTextHighlight={previous.textHighlight}
              toImageAnnotations={annotationsFor(pair.to, review.annotationsForLabel)}
              toTextHighlight={versionTextHighlight}
            />
          ) : isComparing ? (
            comparison.error ? (
              <ReadFailure error={comparison.error} retry={() => comparison.refetch()} />
            ) : (
              <RegionSkeleton shape="text" />
            )
          ) : mode === "change" && current && visibleChangeParts.length > 0 ? (
            <DeliverableChangeStack
              id={id}
              version={current.number}
              parts={visibleChangeParts}
              full
              titlePrefix={data.deliverable.name}
              onFollow={onFollow}
              onOpenPart={openStageSlide}
              textHighlight={versionTextHighlight}
              showSource={showSource}
            />
          ) : current && part ? (
            <DeliverablePartView
              id={id}
              version={current.number}
              part={part}
              full
              title={data.deliverable.name}
              onFollow={onFollow}
              onOpenMedia={from => openStageSlide(`whole:${part.label}`, from)}
              imageAnnotations={annotationsFor(part, review.annotationsForLabel)}
              textHighlight={versionTextHighlight}
              showSource={showSource}
            />
          ) : !current ? (
            <Message tone="empty" size="line" title={data.deliverable.note || t("deliverable.noVersion")} />
          ) : null}
          </div>
        </div>
      </div>
      {viewer}
    </div>
  );
}

/**
 * The parts of the version in one row that scrolls sideways, so the part shown below stays on screen however many
 * parts there are. A part chosen out of view (opened from an embed) is brought into view; one pressed in view stays put.
 */
function PartStrip({ options, selected, onPick }: { options: readonly string[]; selected?: string; onPick: (label: string) => void }) {
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  const more = useScrollMore(strip);
  useEffect(() => {
    const chosen = strip?.querySelector('[aria-pressed="true"]');
    if (strip && chosen) bringIntoRow(strip, chosen);
  }, [strip, selected]);
  return (
    <div ref={setStrip} data-stage-parts="" data-more={more} className="mb-(--inbox-sp-3) overflow-x-auto scroll-more-x [scrollbar-width:none]">
      <div className="flex w-max gap-1.5">
        {options.map(option => (
          <Button
            key={option}
            variant="quiet"
            data-stage-toggle=""
            aria-pressed={option === selected}
            onClick={() => onPick(option)}
            className="min-h-(--inbox-ctrl-h) shrink-0 px-2.5 whitespace-nowrap"
          >
            {option}
          </Button>
        ))}
      </div>
    </div>
  );
}
