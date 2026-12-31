import { useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { deliverablePartPath, type TaskChecklistTimeline, type TaskChecklistView } from "@alpacawork/contract";
import { Button, HEAD_MARK_GAP } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { NewsList } from "@/components/ui/news-list";
import { ReadFailure, useReadAppearance, useTabWaited } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { SummaryGrid } from "@/components/ui/summary-grid";
import { Tag } from "@/components/ui/tag";
import { isImage } from "@/domain/task-files";
import { formatClock, formatLogTime } from "@/domain/time";
import type { ChecklistViewerTarget, DeliverableView } from "@/domain/viewer-target";
import { CheckVerification } from "@/features/checks/CheckVerification";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { panelBar } from "@/lib/panel-bar";
import { cn } from "@/lib/utils";
import { openTaskLink } from "@/state/bootstrap";
import type { CheckSubjectPosition } from "@/state/history-step";
import { useNarrow } from "@/state/view-store";
import { openDeliverableFromCheck, openInboxCheck } from "../inbox/state";
import type { MediaAnnotation } from "./AnnotatedMedia";
import { checkNow, useCheckReading, type checkPoint, type CheckSubject, type CheckVerdict } from "./check-reading";
import { collectAreaAnnotations, findTextEvidence } from "./deliverable-evidence";
import { deliverableTypeBadge } from "./DeliverablePartView";
import { DeliverableStage, type CheckSubjectOverlay } from "./DeliverableStage";
import { COLUMN, useStageHistoryLayout } from "./reading-column";
import { RUN_WORK_COLUMNS, RunWorkMetaRows } from "./RunWorkMeta";
import { useChecklistTimeline } from "./turns/ChecklistTimeline";
import { CheckSourceMeta } from "./turns/Checklist";
import { resultSkillNames } from "./turns/checklist-timeline-rows";
import { ResultSkills } from "./turns/ResultSkills";
import { TurnWordsScope } from "./turns/task-facts";
import { useViewerReading } from "./viewer/reading";
import { VerdictSquare } from "./VerdictSquare";
import { OPEN_TINT, ROW_THUMB } from "./deliverable-look";
import { STAGE_HISTORY_SPLIT } from "@/components/ui/reading";
import { CHECK_TONE, lookOf, type CheckLook } from "@/components/ui/check-look";
import { CheckMark } from "@/components/ui/check-mark";
import { DisclosureBody } from "@/components/ui/disclosure";

type ChecklistItem = TaskChecklistView["groups"][number]["items"][number];

/** The checklist read that owns the opened check: its resolved item, wait, or failure to read the checklist. */
export type CheckStageChecklist =
  | { state: "ready"; item?: ChecklistItem }
  | { state: "pending" }
  | { state: "failed"; error: unknown; retry: () => void };

const isImagePath = (path: string | null | undefined) => !!path && isImage(path);

/** Where the check stands: a result, with what is said about it, or what goes on without one. */
function StatusRow({ look, result }: { look: CheckLook; result?: { words: string; about: ReactNode; end: ReactNode } | null }) {
  const { t } = useTranslation("reader");
  return (
    <div {...(result ? { "data-check-verdict-row": "" } : { "data-check-status-row": look })} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm font-semibold">
          <CheckMark look={look} className="size-4" />
          <span className={CHECK_TONE[look]}>{result?.words ?? t(`turns.checklist.status.${look}`)}</span>
        </span>
        {result?.about}
      </div>
      {result?.end}
    </div>
  );
}

/** The head's bar: the same height whether the check is read, waited for or failed, so its gear stands still. */
export function CheckHead({ showTitle, children }: { showTitle: boolean; children: ReactNode }) {
  return <header ref={panelBar} data-check-header="" data-panel-bar="" className={cn("flex-none border-b border-line bg-surface px-pane", showTitle ? "py-2" : "py-1.5")}>
    {/* The history button stays beside the title and the title wraps. On a phone the title takes its width first. */}
    <div className={cn("flex items-center gap-x-2 gap-y-1 narrow:flex-wrap", showTitle && "min-h-9")}>{children}</div>
  </header>;
}

/**
 * Center-tab check detail stage:
 * - Owns check-level chrome: status, verdict history rail/drawer, OK/NG verdict note, pass criteria,
 *   and N:M multi-subject switching (`verdict.subjects[]`).
 * - Delegates all subject deliverable viewing, comparison, source/split toggles, base-version switching,
 *   media galleries, and fullscreen sliders to the single Owner (`DeliverableStage` embedded presentation).
 */
export function CheckStage({
  target,
  checklist,
  projectId,
  presentation = "pane",
  showTitle = presentation !== "panel",
  gear,
}: {
  target: ChecklistViewerTarget & { item: string };
  checklist: CheckStageChecklist;
  projectId?: string;
  presentation?: "pane" | "panel";
  showTitle?: boolean;
  /** On to the checks to reuse, at the head's end. */
  gear?: ReactNode;
}) {
  const { t, i18n } = useTranslation("reader");
  const narrow = useNarrow();

  // The address alone says which point of the check is shown (`seq`: just after that event, as a past row or a chosen
  // verdict names it). The stage is mounted per check, so moving between points of one check keeps its history pane as
  // the reader left it and the last read on screen until the next arrives.
  const [historyOpen, setHistoryOpen] = useState<boolean>(!!target.seq);
  const { initial, note } = useViewerReading();
  const [subjectPosition, setSubjectPosition] = useState(initial?.checkSubject);
  const { historyRead, point, addressed, drawable } = useCheckReading(target, checklist.state, subjectPosition);
  const {
    verdicts, reversedVerdicts, latestEntry, activeEntry, shownStatus, isPastVerdict, pairedComparison,
    activeSubjects, subjectPosition: subjectPositionForVerdict, subjectIdx, activeSubject, subjectTarget,
  } = point;
  const selectSubject = (position: CheckSubjectPosition) => {
    setSubjectPosition(position);
    note({ checkSubject: position });
  };

  const checklistItem = checklist.state === "ready" ? checklist.item : undefined;

  // The header and history rail keep the last read while another point loads; the detail body shows only once all it is
  // drawn from is here (or was waited for long enough), and what changes in a point already shown is taken up in place.
  const pointKey = String(target.seq ?? "");
  const waited = useTabWaited(!drawable && `point ${pointKey}`);
  const detailReady = useReadAppearance(drawable || waited, pointKey).shown && addressed;
  // Points, the present included, are opened as any list opens a check, so the tab and the address name what is shown
  // and the same row reopens it.
  const showLatest = () => openInboxCheck(target.task, target.item);
  // A verdict's confirmed skills and confirming Run belong to the point on screen, never to the last read left as a placeholder.
  const activeRunId = detailReady ? activeEntry?.verdict.run_id ?? null : null;
  const timelineRead = useChecklistTimeline(target.task, checklistItem, activeRunId);
  const skillNamesBySeq = useMemo(
    () => checklistItem ? resultSkillNames(checklistItem, timelineRead.data) : new Map<number, string[]>(),
    [checklistItem, timelineRead.data],
  );
  // A new result arrives before what was done for it is read: what the details show stands until that is, rather than
  // their rows leaving and coming back.
  const unread = !timelineRead.isError && !!activeEntry
    && (timelineRead.isPlaceholderData || activeEntry.verdict.seq > (checklistItem?.events.at(-1)?.seq ?? 0));
  const shownWork = useRef<{ run: TaskChecklistTimeline["runs"][string] | null; skills: string[] }>({ run: null, skills: [] });
  const work = unread ? shownWork.current : {
    run: !timelineRead.isError && activeRunId ? timelineRead.data?.runs[activeRunId] ?? null : null,
    skills: activeEntry ? skillNamesBySeq.get(activeEntry.verdict.seq) ?? [] : [],
  };
  if (detailReady) shownWork.current = work;

  const title = historyRead.data?.text || checklistItem?.text || target.item;
  const { status = "unchecked", checking } = checkNow(checklistItem, historyRead.data);
  // With no result in effect, the history is the only way to its past results, so one is enough to offer it.
  const hasHistory = verdicts.length > (latestEntry ? 1 : 0);
  const showHistoryStrip = hasHistory && historyOpen;

  const activeTextEvidence = activeEntry ? findTextEvidence([activeEntry.verdict], activeEntry.verdict.kind) : null;
  const multipleDeliverablesInHistory = useMemo(() => {
    const ids = new Set<string>();
    for (const v of verdicts) {
      for (const s of v.subjects) ids.add(s.deliverable);
    }
    return ids.size > 1;
  }, [verdicts]);

  const failure = historyRead.error && !historyRead.data
    ? { error: historyRead.error, retry: () => historyRead.refetch(), what: undefined }
    : checklist.state === "failed"
      ? { ...checklist, what: t("turns.checklist.unread") }
      : null;

  const { stage, fitsRail } = useStageHistoryLayout(!failure);

  if (failure) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-surface">
        {gear && <CheckHead showTitle={showTitle}><span className="ms-auto flex">{gear}</span></CheckHead>}
        <div className="p-4"><ReadFailure error={failure.error} what={failure.what} retry={failure.retry} size="region" /></div>
      </div>
    );
  }

  const checkOverlay = activeSubject && activeEntry
    ? buildCheckSubjectOverlay({
        taskId: target.task,
        itemId: target.item ?? "",
        activeSubject,
        activeEntry,
        point,
        activeTextEvidence,
        okLabel: t("deliverable.verdictOk"),
      })
    : undefined;

  const inPanel = presentation === "panel";
  const useHistoryRail = !narrow && !inPanel && fitsRail;
  const wide = !!activeSubject;
  const showHeader = !!gear || !!historyRead.data && (showTitle || hasHistory);
  const displayStatus = isPastVerdict ? shownStatus ?? status : status;
  /** Said above its last result, which stands until the new one comes. A past result says nothing of now. */
  const checkingNow = !isPastVerdict && lookOf(status, checking) === "checking";

  return (
    <div ref={stage} data-check-stage={`${target.task}/${target.item}`} className="flex min-h-0 flex-1 flex-col bg-surface text-ink">
      {/* Header stays full pane width (reading-column.ts) so the history toggle never shifts horizontally.
          When the surrounding sheet already shows this check's title, omit the header unless it has marks to hold. */}
      {showHeader && (
        <CheckHead showTitle={showTitle}>
          {showTitle && historyRead.data && (
            <h2 className="m-0 min-w-0 text-base font-semibold text-ink text-balance wrap-anywhere narrow:text-sm">
              {title}
            </h2>
          )}

          {(hasHistory || gear) && <span className={cn("ms-auto flex shrink-0 items-center", HEAD_MARK_GAP)}>
            {hasHistory && (
              <Button
                variant="quiet"
                data-check-history-toggle=""
                aria-expanded={historyOpen}
                onClick={() => setHistoryOpen(prev => !prev)}
                className={cn("touch-target-y", OPEN_TINT)}
              >
                <Icon name="history" className="size-3.5" />
                <span>{t("entries.history")}</span>
                <span className="tabular-nums text-muted">{verdicts.length}</span>
              </Button>
            )}
            {gear}
          </span>}
        </CheckHead>
      )}

      {/* A narrow stage keeps history and detail in the same scrollport. */}
      <div
        ref={measureScrollGutter}
        data-sheet-scroll={!useHistoryRail ? "" : undefined}
        className={cn(
          "min-h-0 flex-1",
          useHistoryRail
            ? cn("grid overflow-hidden", showHistoryStrip ? STAGE_HISTORY_SPLIT : "grid-cols-1")
            : "overflow-y-auto scroll-gutter-bleed",
        )}
      >
        {showHistoryStrip && (
          <aside
            ref={measureScrollGutter}
            aria-label={t("entries.history")}
            data-check-history-rail=""
            className={cn(
              "flex min-w-0 flex-col bg-surface",
              useHistoryRail
                ? "h-full overflow-y-auto border-r border-line scroll-gutter-bleed"
                : "border-b border-line pb-1",
            )}
          >
            <NewsList deps={[reversedVerdicts]}>
              <ol className="m-0 list-none space-y-0.5 p-2">
                {reversedVerdicts.map(({ verdict, round }) => {
                  const isSelected = activeEntry?.verdict.seq === verdict.seq;
                  const subj = verdict.subjects[0];
                  const extraSubjects = Math.max(0, verdict.subjects.length - 1);
                  const subjIsImg = subj?.preview?.kind === "file" && isImagePath(subj.preview.path);
                  return (
                    <li key={verdict.seq} data-motion-key={verdict.seq} data-motion-row="">
                      <button
                        type="button"
                        data-stage-rail-row=""
                        data-check-history-row={round}
                        aria-pressed={isSelected}
                        onClick={() => {
                          openInboxCheck(target.task, target.item, verdict.seq);
                          if (narrow) setHistoryOpen(false);
                        }}
                        className="flex min-h-11 w-full cursor-pointer items-center gap-2 px-2 py-2 text-left"
                      >
                        {subj && <span className={ROW_THUMB}>
                          {subjIsImg ? (
                            <img
                              alt=""
                              className="size-full object-cover"
                              src={deliverablePartPath(subj.deliverable, subj.version, subj.preview!.label)}
                            />
                          ) : (
                            <span>{deliverableTypeBadge(subj.preview?.path)}</span>
                          )}
                        </span>}
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5 text-xs">
                            <VerdictSquare kind={verdict.kind} />
                            <strong className={cn("font-semibold tabular-nums", CHECK_TONE[verdict.kind])}>
                              {t("turns.checklist.timeline.nthResult", {
                                n: round,
                                what: t(verdict.kind === "ok" ? "deliverable.verdictOk" : "deliverable.verdictNg"),
                              })}
                            </strong>
                            {!subj && (
                              <time className="ml-auto shrink-0 tabular-nums text-soft in-aria-pressed:text-muted">{formatClock(verdict.at)}</time>
                            )}
                          </span>
                          {subj && (
                            <span className="mt-0.5 flex items-center gap-1.5 text-xs tabular-nums text-muted">
                              <span className="min-w-0 truncate">
                                {multipleDeliverablesInHistory ? `${subj.name} · ` : ""}
                                {t("deliverable.version", { n: subj.version })}
                                {extraSubjects > 0 ? ` (+${extraSubjects})` : ""}
                              </span>
                              <time className="ml-auto shrink-0 text-soft in-aria-pressed:text-muted">{formatClock(verdict.at)}</time>
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </NewsList>
          </aside>
        )}

        <div ref={measureScrollGutter} className={cn("@container/check-detail min-w-0 py-4 narrow:py-3", useHistoryRail ? "h-full overflow-y-auto scroll-gutter" : "px-pane")}>
          <div data-reading-column={wide ? "wide" : ""} className={cn("flex min-w-0 flex-col gap-4", !wide && COLUMN.body)}>
            {!detailReady ? (
              <RegionSkeleton shape="text" />
            ) : (
              <>
                {isPastVerdict && (
                  <div
                    data-past-verdict-banner=""
                    className="flex flex-wrap items-center justify-between gap-2 rounded-box border border-lit-line bg-well px-3 py-2 text-xs"
                  >
                    <span className="font-medium text-ink">
                      {activeEntry
                        ? t("deliverable.viewingPastVerdict", {
                            n: activeEntry.round,
                            what: t(activeEntry.verdict.kind === "ok" ? "deliverable.verdictOk" : "deliverable.verdictNg"),
                          })
                        : t("deliverable.viewingPastState", { state: t(`turns.checklist.status.${shownStatus ?? "unchecked"}`) })}
                    </span>
                    <Button
                      variant="quiet" size="note"
                      className="touch-target-y -my-1.5"
                      onClick={showLatest}
                    >
                      {latestEntry
                        ? t("deliverable.latestVerdict", {
                            n: latestEntry.round,
                            what: t(latestEntry.verdict.kind === "ok" ? "deliverable.verdictOk" : "deliverable.verdictNg"),
                          })
                        : t(`turns.checklist.status.${status}`)}
                    </Button>
                  </div>
                )}

                {/* What stands of the check: that it is looked at again, over the result and reason it goes on from, which glide whole as that line comes and goes. As one result takes another's place, what is under them glides. */}
                <div className="min-w-0">
                  <DisclosureBody open={checkingNow && !!activeEntry} release><div className="pb-3"><StatusRow look="checking" /></div></DisclosureBody>
                  <DisclosureBody open swap={`${activeEntry?.verdict.seq ?? "none"}`}>
                    <div className="flex min-w-0 flex-col gap-4">
                      {/* The mark of now turns from one state into the next; a past result chosen is another mark. */}
                      <StatusRow key={isPastVerdict ? activeEntry?.verdict.seq : "now"} look={activeEntry?.verdict.kind ?? (checkingNow ? "checking" : displayStatus)} result={activeEntry && {
                        words: t("turns.checklist.timeline.nthResult", {
                          n: activeEntry.round,
                          what: t(activeEntry.verdict.kind === "ok" ? "deliverable.verdictOk" : "deliverable.verdictNg"),
                        }),
                        about: <>
                          <time className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted" dateTime={activeEntry.verdict.at}>
                            {formatLogTime(activeEntry.verdict.at, i18n.language)}
                          </time>
                          {pairedComparison && activeEntry.verdict.kind === "ok" && !isPastVerdict && (
                            <Tag tone={pairedComparison.addressed ? "ok-tint" : undefined}>
                              {t(pairedComparison.addressed ? "deliverable.addressedByNg" : "deliverable.nextChecked")}
                            </Tag>
                          )}
                        </>,
                        end: activeSubjects.length === 1 && activeSubject && (
                          <span className="min-w-0 truncate text-xs text-muted">
                            {activeSubject.name} · {t("deliverable.version", { n: activeSubject.version })}
                          </span>
                        ),
                      }} />

                      {/* Reason callout */}
                      {activeEntry?.verdict.note && (
                        <div
                          data-verdict-note={activeEntry.verdict.kind}
                          className={cn(
                            "rounded-r-box border-l-2 px-3 py-2 text-sm text-ink",
                            activeEntry.verdict.kind === "ng"
                              ? "border-(--sent-back) bg-verdict-ng-wash"
                              : "border-done bg-verdict-ok-wash",
                          )}
                        >
                          <p className="m-0 whitespace-pre-wrap wrap-anywhere">{activeEntry.verdict.note}</p>
                        </div>
                      )}
                    </div>
                  </DisclosureBody>
                </div>

                {activeEntry && (
                  <>
                    {/* N:M subject switcher when a check verdict inspected multiple deliverables */}
                    {activeSubjects.length > 1 && (
                      <div
                        role="group"
                        aria-label={t("deliverable.subjects")}
                        data-check-subjects=""
                        className="flex flex-wrap items-center gap-1.5"
                      >
                        {activeSubjects.map((subj, idx) => (
                          <Button
                            key={`${subj.deliverable}@${subj.version}`}
                            type="button"
                            variant="quiet"
                            data-check-subject={subj.deliverable}
                            aria-pressed={idx === subjectIdx}
                            onClick={() => selectSubject({ verdict: activeEntry.verdict.seq, index: idx })}
                            className="touch-target-y max-w-full"
                          >
                            <span className="min-w-0 truncate font-medium">{subj.name}</span>
                            <span className="shrink-0 tabular-nums text-muted">
                              {t("deliverable.version", { n: subj.version })}
                            </span>
                          </Button>
                        ))}
                      </div>
                    )}

                    {/* Unified deliverable inspection surface (shared Owner with DeliverableStage) */}
                    {subjectTarget && (
                      <DeliverableStage
                        key={`${activeSubject!.deliverable}@${activeSubject!.version}:${activeEntry.verdict.seq}`}
                        presentation="embedded"
                        target={subjectTarget}
                        checkOverlay={checkOverlay}
                        onFollow={openTaskLink}
                        onViewChange={(changes: DeliverableView) => selectSubject({
                          verdict: activeEntry.verdict.seq,
                          index: subjectIdx,
                          view: { ...subjectPositionForVerdict?.view, ...changes },
                        })}
                      />
                    )}
                  </>
                )}

                {/* Pass criteria, reason, method and the skills confirmed before the shown verdict, open from the start */}
                {checklistItem && (
                  <div data-check-details className="border-t border-line pt-2">
                    <SummaryGrid className={cn(
                      "my-2 @max-[14rem]/check-detail:grid-cols-1 @max-[14rem]/check-detail:gap-y-0.5 @max-[14rem]/check-detail:[&>dt]:text-xs @max-[14rem]/check-detail:[&>dd:not(:last-child)]:mb-2",
                      RUN_WORK_COLUMNS,
                    )}>
                      <dt>{t("turns.checklist.pass")}</dt>
                      <dd className="whitespace-pre-wrap wrap-anywhere text-ink">{checklistItem.pass}</dd>
                      {checklistItem.reason && (
                        <>
                          <dt>{t("turns.checklist.reasonLabel")}</dt>
                          <dd className="whitespace-pre-wrap wrap-anywhere text-ink">{checklistItem.reason}</dd>
                        </>
                      )}
                      <dt>{t("turns.checklist.howLabel")}</dt>
                      <dd><CheckVerification check={checklistItem} t={t} /></dd>
                      <CheckSourceMeta item={checklistItem} scope={projectId ? { task: target.task, project: projectId } : null} t={t} />
                      {work.run && <TurnWordsScope><RunWorkMetaRows run={work.run} timeNote={t("turns.checklist.workTimeNote")} /></TurnWordsScope>}
                    </SummaryGrid>
                    {!!activeEntry && !!activeRunId && timelineRead.isError && (
                      <ReadFailure className="mb-2" error={timelineRead.error} what={t("turns.checklist.timeline.unread")} retry={() => timelineRead.refetch()} />
                    )}
                    <TurnWordsScope><ResultSkills names={work.skills} className="mb-2" /></TurnWordsScope>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function buildCheckSubjectOverlay({
  taskId,
  itemId,
  activeSubject,
  activeEntry,
  point: { canComparePairedNg, pairedComparison, ngVerdictForArea, compareWhole },
  activeTextEvidence,
  okLabel,
}: {
  taskId: string;
  itemId: string;
  activeSubject: CheckSubject;
  activeEntry: { verdict: CheckVerdict; round: number };
  point: ReturnType<typeof checkPoint>;
  activeTextEvidence: ReturnType<typeof findTextEvidence>;
  okLabel: string;
}): CheckSubjectOverlay {
  const ngAreasForLabel = (partLabel: string): MediaAnnotation[] =>
    ngVerdictForArea
      ? collectAreaAnnotations([ngVerdictForArea], activeSubject.deliverable, "ng", undefined, partLabel)
      : [];
  const okMirrorForLabel = (partLabel: string): MediaAnnotation[] =>
    ngAreasForLabel(partLabel).map(a => ({
      ...a,
      id: `ok-${a.id}`,
      tone: "ok",
      label: okLabel,
    }));

  return {
    initialCompareWhole: compareWhole,
    fromVerdictBadge: canComparePairedNg ? "ng" : undefined,
    toVerdictBadge: canComparePairedNg ? "ok" : undefined,
    fromNote: canComparePairedNg ? pairedComparison?.ng.note : undefined,
    fromAnnotations: canComparePairedNg ? ngAreasForLabel : undefined,
    toAnnotations: canComparePairedNg
      ? okMirrorForLabel
      : activeEntry.verdict.kind === "ng"
        ? ngAreasForLabel
        : undefined,
    textHighlight: activeTextEvidence,
    onOpenDeliverable: options => openDeliverableFromCheck(taskId, activeSubject.deliverable, itemId, options),
  };
}
