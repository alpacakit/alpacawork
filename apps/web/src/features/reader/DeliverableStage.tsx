import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { deliverableFrame, deliverablePartPath } from "@alpacawork/contract";
import { CHECK_ID, CHECK_REASON, CHECK_TITLE } from "@/components/ui/check-look";
import { Words } from "@/components/ui/words";
import { useListMotion } from "@/lib/motion";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton, useHoldsOpening } from "@/components/ui/skeleton";
import { originalUrl, pageUrl } from "@/data/task-file-url";
import { baseName } from "@/domain/task-files";
import { decodeText } from "@/domain/text-bytes";
import { formatLogTime } from "@/domain/time";
import { deliverableAddress, type DeliverableMode, type DeliverableViewerTarget, type DeliverableView } from "@/domain/viewer-target";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { useWidthBucket } from "@/lib/element-width";
import { panelBar } from "@/lib/panel-bar";
import { cn } from "@/lib/utils";
import type { FollowLink } from "@/state/bootstrap";
import { useNarrow } from "@/state/view-store";
import { DeliverableTabLink } from "./DeliverableTabLink";
import { useDeliverableDeskView } from "./deliverable-desk-view";
import { deskSourceSlot } from "../inbox/desk-tabs";
import { openInboxCheck, openInboxDeliverableHtml, type OpenItemOptions } from "../inbox/state";
import type { MediaAnnotation } from "./AnnotatedMedia";
import { useDeliverableBytes, useDeliverableFrameState, useDeliverableRead, useDeliverableReviews, useFrameDrawable } from "./deliverable-data";
import {
  classifyDeliverablePart,
  compareSlideSide,
  fitsDeliverableSplit,
  isDeliverableTextPart,
  isDeliverableMediaPart,
  isTextComparableKind,
  rendersAsLineRows,
  resolveCompareBaseOptions,
  resolveDeliverableMediaSlides,
  supportsSourceToggle,
  toSliderImages,
  type DeliverableSlideKey,
} from "./deliverable-view";
import { DeliverableItemList } from "./DeliverableItemList";
import { DeliverableModeToggle } from "./DeliverableModeToggle";
import { FrameOpenActions } from "./FrameOpenActions";
import {
  DeliverableChangeStack,
  DeliverablePartCompare,
  DeliverablePartView,
  type TextHighlight,
} from "./DeliverablePartView";
import { DeliverableRestartAction } from "./DeliverableRestartAction";
import { NG_NOTE_PRESS, STAGE_TOGGLE } from "./deliverable-look";
import { diffLooks, readDiff, readsAsProse, type ReadDiff } from "./diff/diff-files";
import { useImageViewer } from "./ImageSlider";
import { DeliverableGitInfo } from "./DeliverableGitInfo";
import { ProductionMeta } from "./ProductionMeta";
import { CheckFolderTag } from "./turns/Checklist";
import { TurnTag } from "./turns/TurnTag";
import { COLUMN, looksWide, useStageHistoryLayout } from "./reading-column";
import { VerdictSquare } from "./VerdictSquare";
import { VersionJournal, type HistoryFilter } from "./VersionJournal";
import { ViewMarks } from "./ViewMarks";
import { HeadTakes, type Takes } from "./viewer/Viewer";
import { STAGE_HISTORY_SPLIT } from "@/components/ui/reading";
import { DisclosureBody } from "@/components/ui/disclosure";

/** Check-specific verdict context injected when DeliverableStage is embedded inside CheckStage. */
export type CheckSubjectOverlay = {
  /** Force whole comparison on initial open when NG/OK area annotations live on the whole image. */
  initialCompareWhole?: boolean;
  /** NG/OK verdict badge over the left (from) and right (to) sides of whole comparison. */
  fromVerdictBadge?: "ng" | "ok";
  toVerdictBadge?: "ng" | "ok";
  /** Preceding NG note shown under the left side during NG->OK comparison. */
  fromNote?: string | null;
  /** Verdict-scoped area annotations for the base (`from`) and active (`to`) sides. */
  fromAnnotations?: (partLabel: string) => readonly MediaAnnotation[];
  toAnnotations?: (partLabel: string) => readonly MediaAnnotation[];
  /** Verdict-scoped text evidence highlight; when defined, overrides deliverable-wide active NG highlight. */
  textHighlight?: TextHighlight | null;
  /** Opens this subject deliverable in its own full center tab. */
  onOpenDeliverable?: (options: DeliverableView & OpenItemOptions) => void;
};

type StagePresentation = "pane" | "panel" | "embedded";

type StageSurfacePolicy = {
  allowHistory: boolean;
  allowMetadata: boolean;
  allowPastActions: boolean;
  showChangeNote: boolean;
  loadDeliverableReviews: boolean;
  retainPrevious: boolean;
  useReadingColumn: boolean;
};

const ITEMS_SIDEBAR_MIN_WIDTH = 768;

/** Single authoritative policy table declaring what each DeliverableStage surface owns. */
const STAGE_SURFACE_POLICY: Record<StagePresentation, StageSurfacePolicy> = {
  pane: {
    allowHistory: true,
    allowMetadata: true,
    allowPastActions: true,
    showChangeNote: true,
    loadDeliverableReviews: true,
    retainPrevious: true,
    useReadingColumn: true,
  },
  panel: {
    allowHistory: true,
    allowMetadata: true,
    allowPastActions: true,
    showChangeNote: true,
    loadDeliverableReviews: true,
    retainPrevious: true,
    useReadingColumn: true,
  },
  embedded: {
    allowHistory: false,
    allowMetadata: false,
    allowPastActions: false,
    showChangeNote: false,
    loadDeliverableReviews: false,
    retainPrevious: false,
    useReadingColumn: false,
  },
};

type DeliverableStageProps = {
  target: DeliverableViewerTarget;
  onFollow: FollowLink;
} & (
  | { presentation: "embedded"; checkOverlay?: CheckSubjectOverlay; onViewChange?: (changes: DeliverableView) => void }
  | { presentation?: "pane" | "panel"; checkOverlay?: undefined; onViewChange?: (changes: DeliverableView) => void }
);

/**
 * Single authoritative deliverable inspection stage used across three surfaces:
 * - `pane`: desktop center tab with a top bar aligned to CenterFileViewer (`data-inbox-subbar`) + version strip
 * - `panel`: phone resource tab, with its title and navigation supplied by the dock
 * - `embedded`: subject viewer inside CheckStage (sharing mode switches, source/split toggles, base-version compare,
 *   media gallery, and fullscreen slider without duplicating inspection code)
 */
export function DeliverableStage(props: DeliverableStageProps) {
  const { target, onFollow, onViewChange } = props;
  const { t } = useTranslation("reader");
  const narrow = useNarrow();
  const presentation: StagePresentation = props.presentation ?? "pane";
  const policy = STAGE_SURFACE_POLICY[presentation];
  const inPanel = presentation === "panel";
  const checkOverlay = props.presentation === "embedded" ? props.checkOverlay : undefined;
  const { open: openViewer, viewer } = useImageViewer();
  const id = target.id;

  const address = deliverableAddress(id, target);
  const [localChanges, setLocalChanges] = useState<DeliverableView>({});
  const controlled = onViewChange !== undefined;
  const view = controlled ? target : { ...target, ...localChanges };
  const { version, mode: modeOverride, against: againstOverride, part: label } = view;
  const changeView = onViewChange ?? ((changes: DeliverableView) => setLocalChanges(previous => ({ ...previous, ...changes })));
  const pickMode = (mode: DeliverableMode) => changeView({ mode });
  const [compareWhole, setCompareWhole] = useState<boolean | undefined>(checkOverlay?.initialCompareWhole);
  const journal = policy.allowHistory && !!view.history;
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>("all");
  const metadata = policy.allowMetadata && !!view.info;
  const [showSource, setShowSource] = useState(false);
  const [splitDiff, setSplitDiff] = useState(false);

  useEffect(() => {
    setHistoryFilter("all");
  }, [target.id]);

  useEffect(() => {
    if (!controlled) setLocalChanges({});
  }, [address, controlled]);

  const frame = useDeliverableFrameState({
    id,
    version,
    against: againstOverride,
    requestedMode: modeOverride,
    label,
    retainPrevious: policy.retainPrevious,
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
    unchangedOptions,
    noFileChanges,
    wholeParts,
    selected,
    part,
    pair,
    taskId,
    chosen,
  } = frame;
  // In a check the stage is drawn once its frame is here (useCheckReading).
  useHoldsOpening(!useFrameDrawable(presentation === "embedded" ? null : { id, version, against: againstOverride, part: label, show: modeOverride }));
  const earlier = isComparing && pair?.earlier && isDeliverableMediaPart(pair.earlier.part) ? pair.earlier : null;
  const earlierFrame = useDeliverableRead(deliverableFrame, { id, version: String(earlier?.version ?? "") }, !!earlier, { task: taskId });

  const opened = { version: current?.number, mode: modeOverride, against: againstOverride, part: label, info: view.info };
  const openShownTab = useDeliverableDeskView(id, frame, opened,
    presentation === "embedded" ? "reference" : presentation === "pane" ? "tab" : null);
  const { review, previous, ready } = useDeliverableReviews(id, current?.number, {
    task: taskId,
    base: isComparing ? base : undefined,
    enabled: policy.loadDeliverableReviews,
  });
  const ngVerdicts = policy.loadDeliverableReviews && ready ? review.ngVerdicts : null;
  const effectiveTextHighlight = checkOverlay && checkOverlay.textHighlight !== undefined
    ? checkOverlay.textHighlight
    : review.textHighlight;

  useEffect(() => {
    setShowSource(false);
    setCompareWhole(checkOverlay?.initialCompareWhole);
  }, [id, current?.number, base, selected, mode, checkOverlay?.initialCompareWhole]);

  // Active file part works in BOTH single and compare modes so top-bar controls (source, split, copy, download) stay available.
  const activeFilePart = isComparing
    ? pair?.to?.kind === "file"
      ? pair.to
      : pair?.from?.kind === "file"
        ? pair.from
        : null
    : mode === "change" && visibleChangeParts.length > 0
      ? visibleChangeParts.length === 1 && visibleChangeParts[0]!.kind === "file"
        ? visibleChangeParts[0]!
        : null
      : part?.kind === "file"
        ? part
        : null;
  const activePartVersion = isComparing
    ? activeFilePart && activeFilePart === pair?.to
      ? current?.number
      : base ?? current?.number
    : current?.number;
  const activeFileKind = activeFilePart ? classifyDeliverablePart(activeFilePart) : null;
  const activePartUrl = activePartVersion && activeFilePart
    ? deliverablePartPath(id, activePartVersion, activeFilePart.label)
    : "";
  const activePartBytes = useDeliverableBytes(
    activePartUrl,
    !!activePartUrl && !!activeFilePart && isDeliverableTextPart(activeFilePart),
  );
  const activePartText = useMemo(
    () => (activePartBytes.data ? decodeText(activePartBytes.data) : undefined),
    [activePartBytes.data],
  );
  const standaloneDiff = useMemo(
    () => !isComparing && activeFileKind === "diff" && typeof activePartText === "string" ? readDiff(activePartText) : undefined,
    [isComparing, activeFileKind, activePartText],
  );
  const standaloneLooks = useMemo(
    () => standaloneDiff?.kind === "files" ? diffLooks(standaloneDiff.files) : null,
    [standaloneDiff],
  );
  const canToggleSource = isComparing
    ? !!activeFilePart && !!pair?.diff && readsAsProse(activeFilePart.path ?? activeFilePart.label)
    : !!activeFilePart && (activeFileKind === "diff" ? standaloneLooks?.source : supportsSourceToggle(activeFilePart));
  const supportsSplit = isComparing
    ? !!pair?.diff && !!activeFileKind && isTextComparableKind(activeFileKind)
    : !!standaloneLooks?.split;
  const readingColumn = useRef<HTMLDivElement>(null);
  const splitFits = useWidthBucket(readingColumn, fitsDeliverableSplit, { active: !!data && !narrow && supportsSplit });
  const canToggleSplit = !narrow && supportsSplit && splitFits;
  const takes = useMemo<Takes>(
    () => ({
      text: activePartText ?? null,
      save: activePartUrl && activeFilePart
        ? { href: originalUrl(activePartUrl), name: baseName(activeFilePart.path ?? activeFilePart.label) }
        : null,
      page: activePartUrl && activeFileKind === "html" ? pageUrl(activePartUrl) : null,
    }),
    [activePartText, activePartUrl, activeFilePart, activeFileKind],
  );

  const { stage, fitsRail } = useStageHistoryLayout(!!data && !(openShownTab && current));
  const useHistoryRail = !narrow && !inPanel && fitsRail;

  if (openShownTab && current) {
    return <DeliverableTabLink id={id} title={frame.name || id} detail={t("deliverable.version", { n: current.number })}
      onOpen={openShownTab} />;
  }

  if (read.isPending && !data) {
    return (
      <StageFallbackShell id={id} presentation={presentation}>
        <RegionSkeleton shape="text" className={presentation === "embedded" ? undefined : "py-4"} />
      </StageFallbackShell>
    );
  }

  if (!data) {
    return (
      <StageFallbackShell id={id} presentation={presentation}>
        <ReadFailure error={read.error} what={read.error ? undefined : id} retry={() => read.refetch()} size="region" />
      </StageFallbackShell>
    );
  }

  const isPast = policy.allowPastActions && !!current && data.latest !== null && current.number !== data.latest;
  const hasMultipleVersions = (data.latest ?? 0) > 1;
  const partPath = part?.kind === "file" ? part.path ?? part.label : null;
  const showsLineRows = !!activeFilePart && rendersAsLineRows(activeFilePart, showSource, !!effectiveTextHighlight);
  const wide = isComparing || showsLineRows || looksWide(partPath);
  const compareBaseOptions = resolveCompareBaseOptions(current, chosen.base);
  // Hide the part strip when change mode already displays every change part (gallery or vertical stack).
  const stripItems = options.length + (unchangedOptions.length > 0 ? 1 : 0);
  const showPartStrip = !noFileChanges && (mode === "compare"
    ? stripItems > 1
    : options.length > 1 && !(mode === "change" && visibleChangeParts.length === changeParts.length));

  const viewMarks = (canToggleSplit || canToggleSource) && (
    <ViewMarks among
      split={canToggleSplit && { value: splitDiff, onChange: setSplitDiff }}
      source={canToggleSource && { value: showSource, onChange: setShowSource }}
    />
  );

  const openHtml = activeFileKind === "html" && activePartVersion && activeFilePart && (
    <Button variant="quiet" size="icon" type="button"
      aria-label={t("deliverable.openHtmlTab")} title={t("deliverable.openHtmlTab")}
      onClick={event => openInboxDeliverableHtml(taskId, {
        deliverableId: id, version: activePartVersion, part: activeFilePart.label,
      }, deskSourceSlot(event.currentTarget))}>
      <Icon name="maximize" className="size-4" />
    </Button>
  );

  const fromAnnotationsFor = checkOverlay?.fromAnnotations ?? previous.annotationsForLabel;
  const toAnnotationsFor = checkOverlay?.toAnnotations ?? review.annotationsForLabel;
  const includeChangeMarksOnTo = !checkOverlay?.toAnnotations;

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
        currentNgAnnotations: toAnnotationsFor,
        previousNgAnnotations: fromAnnotationsFor,
      })
    : [];

  const openStageSlide = (slideKey: DeliverableSlideKey, from: HTMLElement | null) => {
    if (!current) return;
    const clickedSide = isComparing ? compareSlideSide(slideKey) : null;
    const slides = clickedSide
      ? resolveDeliverableMediaSlides({
          id,
          version: current.number,
          base,
          title: data.deliverable.name,
          view: frame,
          scope: "stage",
          compareWhole: compareWhole ?? preferWholeCompare,
          formatVersion: n => t("deliverable.version", { n }),
          currentNgAnnotations: toAnnotationsFor,
          previousNgAnnotations: fromAnnotationsFor,
          compareSide: clickedSide,
          clickedSlideKey: slideKey,
          earlierParts: earlierFrame.data?.parts,
        })
      : stageSlides;
    const active = slides.findIndex(slide => slide.key === slideKey);
    if (active < 0) return;
    openViewer(from, toSliderImages(slides, index => `${id}@${current.number}:${index}`), active);
  };

  // Paired NG/OK mirror annotations only align when comparing against the exact NG verdict base version.
  const usingPairedNgOverlay =
    !!checkOverlay?.fromVerdictBadge &&
    base === target.against;

  const content = (
    <DeliverableStageContent
      id={id}
      data={data}
      current={current}
      run={run}
      base={base}
      mode={mode}
      isComparing={isComparing}
      comparison={comparison}
      chosen={chosen}
      options={options}
      unchangedOptions={unchangedOptions}
      noFileChanges={noFileChanges}
      wholeParts={wholeParts}
      presentation={presentation}
      showPartStrip={showPartStrip}
      onPickPart={part => changeView({ part })}
      onOpenWholePart={part => changeView({ part, mode: "whole" })}
      part={part}
      pair={pair}
      visibleChangeParts={visibleChangeParts}
      focusComparisons={focusComparisons}
      compareWhole={compareWhole ?? preferWholeCompare}
      preferWholeCompare={preferWholeCompare}
      onCompareWholeChange={setCompareWhole}
      compareBaseOptions={compareBaseOptions}
      onCompareBaseChange={against => changeView({ against, mode: "compare" })}
      // Where nothing above offers it (several changes at once), each diff offers its own.
      showSource={canToggleSource ? showSource : undefined}
      splitDiff={splitDiff && canToggleSplit}
      readingColumn={readingColumn}
      decodedText={activePartText}
      standaloneDiff={standaloneDiff}
      wide={wide}
      useReadingColumn={policy.useReadingColumn}
      showChangeNote={policy.showChangeNote}
      metadata={policy.allowMetadata && metadata}
      ngVerdicts={ngVerdicts}
      onFollow={onFollow}
      onOpenSlide={openStageSlide}
      annotationsFor={annotationsFor}
      fromAnnotationsFor={fromAnnotationsFor}
      toAnnotationsFor={toAnnotationsFor}
      includeChangeMarksOnTo={includeChangeMarksOnTo}
      previousTextHighlight={previous.textHighlight}
      effectiveTextHighlight={effectiveTextHighlight}
      fromVerdictBadge={usingPairedNgOverlay ? checkOverlay?.fromVerdictBadge : undefined}
      toVerdictBadge={usingPairedNgOverlay ? checkOverlay?.toVerdictBadge : undefined}
      fromNote={usingPairedNgOverlay ? checkOverlay?.fromNote : undefined}
    />
  );

  if (presentation === "embedded") {
    return (
      <section
        data-deliverable-stage={id}
        data-deliverable-embedded=""
        data-deliverable-view={mode}
        aria-label={data.deliverable.name}
        className="flex min-w-0 flex-col overflow-hidden rounded-box border border-line bg-surface text-ink"
      >
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-surface px-3 py-2">
          <DeliverableModeToggle availableModes={availableModes} mode={chosen.mode} onSelect={pickMode} />
          {current && (
            <span className="text-xs font-medium tabular-nums text-muted">
              {t("deliverable.version", { n: current.number })}
            </span>
          )}
          <div className="ms-auto flex flex-wrap items-center gap-1">
            {viewMarks}
            {openHtml}
            <HeadTakes takes={takes} words={false} />
            {checkOverlay?.onOpenDeliverable && (
              <FrameOpenActions name={data.deliverable.name}
                onOpenInTab={() => checkOverlay.onOpenDeliverable?.(opened)}
                onOpenMaximized={() => checkOverlay.onOpenDeliverable?.({ ...opened, maximize: true })} />
            )}
          </div>
        </header>
        <div className="flex min-w-0 flex-col gap-3 p-3">
          {content}
        </div>
        {viewer}
      </section>
    );
  }

  const latestButton = isPast ? (
    <Button
      variant="quiet" size="small"
      data-deliverable-latest=""
      className="touch-target-y"
      onClick={() => changeView({ version: undefined, mode: undefined, against: undefined })}
    >
      {t("deliverable.latest", { n: data.latest })}
    </Button>
  ) : null;

  const restartAction = taskId && isPast && current ? (
    <DeliverableRestartAction
      taskId={taskId}
      deliverableName={data.deliverable.name}
      version={current.number}
      latest={data.latest}
      parts={data.parts}
    />
  ) : null;

  const historyButton = hasMultipleVersions ? (
    <Button size="small"
      variant="quiet"
      data-history-toggle=""
      aria-expanded={journal}
      onClick={() => changeView({ history: !journal })}
      className={cn(STAGE_TOGGLE, "shrink-0")}
    >
      <Icon name="history" className="size-3.5" />
      {t("deliverable.history")}
      <Words className="tabular-nums text-muted">{data.latest!}</Words>
    </Button>
  ) : null;

  const compactPane = !inPanel && !fitsRail;
  const infoButton = current ? (
    <Button size="small"
      variant="quiet"
      type="button"
      data-production-toggle=""
      aria-expanded={metadata}
      onClick={() => changeView({ info: !metadata })}
      className={cn(STAGE_TOGGLE, "shrink-0")}
    >
      <Icon name="info" className="size-4" />
      {compactPane ? <span className="sr-only">{t("deliverable.info")}</span> : t("deliverable.info")}
    </Button>
  ) : null;

  const selectHistoryVersion = (version: number) => changeView({
    version, part: undefined, mode: undefined, against: undefined, ...(narrow && { history: false }),
  });

  const showSecondaryBar = !!current && (availableModes.length >= 2 || hasMultipleVersions || isPast || !!current.turn);
  const hasViewToggles = !!(viewMarks || openHtml);
  const hasActionTools = !!(takes.text !== null || takes.save || infoButton);
  const toolControls = (
    <>
      {viewMarks}
      {openHtml}
      {hasViewToggles && hasActionTools && (
        <span aria-hidden="true" data-tool-divider="" className="mx-1.5 h-4 w-px shrink-0 bg-line" />
      )}
      <HeadTakes takes={takes} words={!narrow && !compactPane} />
      {infoButton}
    </>
  );
  const hasModes = availableModes.length >= 2;
  const panelRowClass = "flex flex-wrap items-center gap-x-2 gap-y-1";
  const panelToolsGroup = (hasViewToggles || hasActionTools) && (
    <div className={cn("ms-auto flex flex-wrap items-center gap-0", hasActionTools && "-me-2")}>
      {toolControls}
    </div>
  );
  const panelVersionActions = (historyButton || latestButton) && (
    <div className="-me-2 ms-auto flex flex-wrap items-center gap-1">
      {historyButton}
      {latestButton}
    </div>
  );

  return (
    <div ref={stage} data-deliverable-stage={id} data-deliverable-view={mode} className="flex min-h-0 flex-1 flex-col bg-surface text-ink">
      {inPanel ? (
        current && (
          <div
            ref={panelBar}
            data-deliverable-modebar=""
            data-panel-bar=""
            className={cn(
              "flex flex-none flex-col gap-2 border-b border-line bg-surface px-pane pt-2 text-xs",
              restartAction ? "pb-3" : "pb-2",
            )}
          >
            {hasModes ? (
              <>
                <div className={panelRowClass}>
                  <DeliverableModeToggle availableModes={availableModes} mode={chosen.mode} onSelect={pickMode} />
                  {panelToolsGroup}
                </div>
                <div className={panelRowClass}>
                  <VersionMeta current={current} latest={data.latest} hasMultipleVersions={hasMultipleVersions} />
                  {panelVersionActions}
                </div>
              </>
            ) : (
              <>
                <div className={panelRowClass}>
                  <VersionMeta current={current} latest={data.latest} hasMultipleVersions={hasMultipleVersions} />
                  {panelToolsGroup}
                </div>
                {panelVersionActions && (
                  <div className={panelRowClass}>
                    {panelVersionActions}
                  </div>
                )}
              </>
            )}
            {restartAction}
          </div>
        )
      ) : (
        <>
          <div data-inbox-subbar="" className="flex flex-none flex-wrap items-center gap-x-2 gap-y-1 bg-surface py-1">
            {/* The tools stay on the title's row: the version goes under a title it does not fit beside. */}
            <div className={cn("flex min-h-8 min-w-0 flex-wrap content-center items-center gap-x-2 gap-y-1", compactPane ? "flex-[1_1_4rem]" : "flex-[1_1_8rem]")}>
              <h2 className={cn("m-0 min-w-0 text-sm font-semibold text-ink", fitsRail ? "truncate" : "line-clamp-2 wrap-anywhere")}>
                {data.deliverable.name}
              </h2>
              {!showSecondaryBar && current && (
                <VersionMeta current={current} latest={data.latest} hasMultipleVersions={false} className="min-h-0 gap-y-1.5" />
              )}
            </div>
            <div className={cn("ms-auto flex min-w-0 max-w-full flex-wrap items-center justify-end", !compactPane && "gap-1")}>
              {toolControls}
            </div>
          </div>

          {/* Secondary deliverable bar: mode switcher, version/time metadata, version history toggle, and version actions. */}
          {showSecondaryBar && current && (
            <div
              data-deliverable-modebar=""
              className="flex flex-none flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-surface px-pane py-2 text-xs"
            >
              <DeliverableModeToggle availableModes={availableModes} mode={chosen.mode} onSelect={pickMode} />
              <div className={cn("min-w-0", !fitsRail && hasModes && "order-last w-full")}>
                <VersionMeta current={current} latest={data.latest} hasMultipleVersions={hasMultipleVersions} />
              </div>
              {(historyButton || latestButton) && (
                <div className={cn("ms-auto flex flex-wrap items-center gap-1", !latestButton && !restartAction && "-me-2")}>
                  {historyButton}
                  {latestButton}
                </div>
              )}
              {restartAction && <div className={cn("min-w-0", !fitsRail && "order-last")}>{restartAction}</div>}
            </div>
          )}
        </>
      )}

      {/* A narrow stage keeps history and content in the same scrollport. */}
      <div
        ref={measureScrollGutter}
        data-sheet-scroll={!useHistoryRail ? "" : undefined}
        className={cn(
          "min-h-0 flex-1",
          useHistoryRail
            ? cn("grid overflow-hidden", journal ? STAGE_HISTORY_SPLIT : "grid-cols-1")
            : "overflow-y-auto scroll-gutter-bleed",
        )}
      >
        {journal && current && (
          <VersionJournal
            id={id}
            task={taskId}
            selected={current.number}
            filter={historyFilter}
            onFilterChange={setHistoryFilter}
            layout={useHistoryRail ? "rail" : "inline"}
            onSelect={selectHistoryVersion}
          />
        )}
        <div ref={measureScrollGutter} className={cn("min-w-0 py-4 narrow:pb-5", useHistoryRail ? "h-full overflow-y-auto scroll-gutter" : "px-pane")}>
          {content}
        </div>
      </div>
      {viewer}
    </div>
  );
}

function StageFallbackShell({
  id,
  presentation,
  children,
}: {
  id: string;
  presentation: StagePresentation;
  children: ReactNode;
}) {
  const isEmbedded = presentation === "embedded";
  return (
    <div
      data-deliverable-stage={id}
      data-deliverable-embedded={isEmbedded || undefined}
      className={cn(
        "flex min-h-0 flex-col bg-surface text-ink",
        isEmbedded ? "rounded-box border border-line p-3" : "flex-1",
      )}
    >
      <div className={cn("flex min-h-0 flex-1 flex-col", !isEmbedded && "px-pane")}>
        {children}
      </div>
    </div>
  );
}

function VersionMeta({
  current,
  latest,
  hasMultipleVersions,
  className,
}: {
  current: NonNullable<FrameState["current"]>;
  latest: number | null;
  hasMultipleVersions: boolean;
  className?: string;
}) {
  const { t, i18n } = useTranslation("reader");
  return (
    <div data-version-meta="" className={cn("inline-flex min-h-(--layout-ctrl-sm-h) max-w-full shrink-0 flex-wrap items-center gap-x-1.5 whitespace-nowrap", className)}>
      <span className="inline-flex items-center gap-0.5 text-xs tabular-nums text-muted">
        <strong className="cap-box font-semibold text-ink">
          {t("deliverable.version", { n: current.number })}
        </strong>
        {hasMultipleVersions && latest !== null && <span className="cap-box">/{latest}</span>}
      </span>
      <time className="cap-box text-xs tabular-nums text-soft" dateTime={current.created_at}>
        {formatLogTime(current.created_at, i18n.language)}
      </time>
      {current.turn && (current.turn.number === null
        ? <span className="text-soft">{t("deliverable.afterReport")}</span>
        : <TurnTag n={current.turn.number} />)}
    </div>
  );
}

type FrameState = ReturnType<typeof useDeliverableFrameState>;
type ReviewState = ReturnType<typeof useDeliverableReviews>;

/** Shared body component for pane, panel, and embedded check views. */
function DeliverableStageContent({
  id,
  data,
  current,
  run,
  base,
  mode,
  isComparing,
  comparison,
  chosen,
  options,
  unchangedOptions,
  noFileChanges,
  wholeParts,
  presentation,
  showPartStrip,
  onPickPart,
  onOpenWholePart,
  part,
  pair,
  visibleChangeParts,
  focusComparisons,
  compareWhole,
  preferWholeCompare,
  onCompareWholeChange,
  compareBaseOptions,
  onCompareBaseChange,
  showSource,
  splitDiff,
  readingColumn,
  decodedText,
  standaloneDiff,
  wide,
  useReadingColumn,
  showChangeNote,
  metadata,
  ngVerdicts,
  onFollow,
  onOpenSlide,
  annotationsFor,
  fromAnnotationsFor,
  toAnnotationsFor,
  includeChangeMarksOnTo,
  previousTextHighlight,
  effectiveTextHighlight,
  fromVerdictBadge,
  toVerdictBadge,
  fromNote,
}: {
  id: string;
  data: NonNullable<FrameState["data"]>;
  current: FrameState["current"];
  run: FrameState["run"];
  base: FrameState["base"];
  mode: FrameState["mode"];
  isComparing: boolean;
  comparison: FrameState["comparison"];
  chosen: FrameState["chosen"];
  options: FrameState["options"];
  unchangedOptions: FrameState["unchangedOptions"];
  noFileChanges: FrameState["noFileChanges"];
  wholeParts: FrameState["wholeParts"];
  presentation: StagePresentation;
  showPartStrip: boolean;
  onPickPart: (label: string) => void;
  onOpenWholePart: (label: string) => void;
  part: FrameState["part"];
  pair: FrameState["pair"];
  visibleChangeParts: FrameState["visibleChangeParts"];
  focusComparisons: FrameState["focusComparisons"];
  compareWhole: boolean;
  preferWholeCompare: boolean;
  onCompareWholeChange: (whole: boolean) => void;
  compareBaseOptions: ReturnType<typeof resolveCompareBaseOptions>;
  onCompareBaseChange: (base: number) => void;
  showSource?: boolean;
  splitDiff: boolean;
  readingColumn: RefObject<HTMLDivElement | null>;
  decodedText?: string | null;
  standaloneDiff?: ReadDiff;
  wide: boolean;
  useReadingColumn: boolean;
  showChangeNote: boolean;
  metadata: boolean;
  ngVerdicts: ReviewState["review"]["ngVerdicts"] | null;
  onFollow: FollowLink;
  onOpenSlide: (slideKey: DeliverableSlideKey, from: HTMLElement | null) => void;
  annotationsFor: FrameState["annotationsFor"];
  fromAnnotationsFor: (label: string) => readonly MediaAnnotation[];
  toAnnotationsFor: (label: string) => readonly MediaAnnotation[];
  includeChangeMarksOnTo: boolean;
  previousTextHighlight: TextHighlight | null;
  effectiveTextHighlight: TextHighlight | null;
  fromVerdictBadge?: "ng" | "ok";
  toVerdictBadge?: "ng" | "ok";
  fromNote?: string | null;
}) {
  const { t } = useTranslation("reader");
  const narrow = useNarrow();
  const bodyFrame = useRef<HTMLDivElement>(null);
  const wideItems = useWidthBucket(bodyFrame, width => width >= ITEMS_SIDEBAR_MIN_WIDTH, {
    initialWidth: presentation === "panel" || narrow ? 390 : 1024,
    ignoreZero: true,
  });
  // Only changes to an already loaded version are news, even if its first read was slow.
  const version = current && ngVerdicts ? `${id}@${current.number}` : null;
  const drawnVersion = useRef<string | null>(null);
  useListMotion(readingColumn, [version, ngVerdicts], () => true, undefined, {
    keepsReading: true,
    travels: () => !version || drawnVersion.current !== version,
  });
  useLayoutEffect(() => { drawnVersion.current = version; }, [version]);
  const showWideItems = showPartStrip && wideItems;
  const itemChanges = mode === "whole" ? data.itemChanges : undefined;
  return (
    <div ref={bodyFrame} data-deliverable-items-layout={showPartStrip ? (wideItems ? "wide" : "compact") : undefined} className="min-w-0">
      {current && (
        <DisclosureBody open={metadata} release><div className="pb-3">
          <DeliverableGitInfo
            id={id}
            task={typeof data.deliverable.task_id === "string" ? data.deliverable.task_id : ""}
            version={current.number}
            parts={data.parts}
            base={isComparing ? base ?? undefined : undefined}
          />
          <ProductionMeta run={run} source={current.source} />
        </div></DisclosureBody>
      )}
      {showPartStrip && !wideItems && (
        <DeliverableItemList layout="compact" options={options} unchangedOptions={unchangedOptions} itemChanges={itemChanges} selected={chosen.part} onPick={onPickPart} />
      )}
      <div className={cn("min-w-0", showWideItems && "grid grid-cols-[minmax(11.5rem,13.5rem)_minmax(0,1fr)] items-start gap-4")}>
        {showWideItems && (
          <DeliverableItemList layout="sidebar" options={options} unchangedOptions={unchangedOptions} itemChanges={itemChanges} selected={chosen.part} onPick={onPickPart} />
        )}
        <div ref={readingColumn} data-reading-column={wide ? "wide" : ""} className={cn("relative min-w-0", !wide && useReadingColumn && COLUMN.body)}>
        {showChangeNote && current?.change && (
          <p
            data-deliverable-change-note=""
            className="mt-0 mb-4 border-s-2 border-lit-line py-0.5 ps-3 text-xs text-muted narrow:mb-5"
          >
            {current.change}
          </p>
        )}

        {!!ngVerdicts?.length && (
          <div data-version-ng-callout="" className="mb-3 flex flex-col gap-2">
            {ngVerdicts.map(v => (
              <button
                key={v.seq}
                type="button"
                data-motion-key={v.seq}
                data-version-verdict={`${v.item}:ng`}
                onClick={() => openInboxCheck(v.task, v.item, v.seq)}
                className={cn(NG_NOTE_PRESS, "grid w-full grid-cols-[auto_minmax(0,1fr)_auto] gap-x-2 gap-y-1")}
              >
                <span className="flex min-h-lh items-center">
                  <VerdictSquare kind="ng" size="sm" />
                  <span className="sr-only">{t("deliverable.verdictNg")}</span>
                </span>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className={CHECK_ID}>{v.item}</span>
                  <CheckFolderTag path={v.path} className="shrink" />
                </span>
                <Icon name="right" className="size-3.5 self-center text-muted" />
                <strong className={cn(CHECK_TITLE, "col-start-2 col-end-4 font-semibold")}>{v.text}</strong>
                {v.note && <span className={cn(CHECK_REASON, "col-start-2 col-end-4 whitespace-pre-wrap")}>{v.note}</span>}
              </button>
            ))}
          </div>
        )}

        <div data-motion-key="content">
        {isComparing && current && base && pair ? (
          <DeliverablePartCompare
            id={id}
            title={data.deliverable.name}
            fromVersion={base}
            toVersion={current.number}
            pair={pair}
            chosenBase={chosen.base}
            fileUnchanged={noFileChanges}
            unchangedParts={wholeParts}
            onOpenWholePart={onOpenWholePart}
            focusComparisons={focusComparisons}
            compareWhole={compareWhole}
            preferWholeCompare={preferWholeCompare}
            compareBaseOptions={compareBaseOptions}
            onCompareBaseChange={onCompareBaseChange}
            showSource={showSource}
            split={splitDiff}
            full
            onFollow={onFollow}
            onCompareWholeChange={onCompareWholeChange}
            onOpenPart={onOpenSlide}
            fromImageAnnotations={annotationsFor(pair.from, fromAnnotationsFor, { includeChangeMarks: false })}
            fromTextHighlight={previousTextHighlight}
            toImageAnnotations={annotationsFor(pair.to, toAnnotationsFor, { includeChangeMarks: includeChangeMarksOnTo })}
            toTextHighlight={effectiveTextHighlight}
            fromVerdictBadge={fromVerdictBadge}
            toVerdictBadge={toVerdictBadge}
            fromNote={fromNote}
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
            onOpenPart={onOpenSlide}
            textHighlight={effectiveTextHighlight}
            showSource={showSource}
            split={splitDiff}
            decodedText={decodedText}
            parsedDiff={standaloneDiff}
          />
        ) : current && part ? (
          <DeliverablePartView
            id={id}
            version={current.number}
            part={part}
            full
            title={data.deliverable.name}
            onFollow={onFollow}
            onOpenMedia={from => onOpenSlide(`whole:${part.label}`, from)}
            imageAnnotations={annotationsFor(part, toAnnotationsFor, { includeChangeMarks: includeChangeMarksOnTo })}
            textHighlight={effectiveTextHighlight}
            showSource={showSource}
            split={splitDiff}
            decodedText={decodedText}
            parsedDiff={standaloneDiff}
          />
        ) : !current ? (
          <Message tone="empty" size="line" title={data.deliverable.note || t("deliverable.noVersion")} />
        ) : null}
        </div>
        </div>
      </div>
    </div>
  );
}
