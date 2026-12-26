import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { checkItemHistory, deliverablePartPath, type TaskChecklistTimeline, type TaskChecklistView } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { NewsList } from "@/components/ui/news-list";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { SummaryGrid } from "@/components/ui/summary-grid";
import { Tag } from "@/components/ui/tag";
import { isImage } from "@/domain/task-files";
import { formatClock, formatLogTime } from "@/domain/time";
import type { ChecklistViewerTarget, DeliverableViewerTarget, DeliverableView } from "@/domain/viewer-target";
import { CheckVerification } from "@/features/checks/CheckVerification";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { openTaskLink } from "@/state/bootstrap";
import type { CheckSubjectPosition } from "@/state/history-step";
import { useNarrow } from "@/state/view-store";
import { openDeliverableFromCheck, openInboxCheck } from "../inbox/state";
import type { MediaAnnotation } from "./AnnotatedMedia";
import { useCheckItemHistory } from "./deliverable-data";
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
import { CHECK_TONE, CHECK_MARK } from "@/components/ui/check-look";

type ChecklistItem = TaskChecklistView["groups"][number]["items"][number];

/** The checklist read that owns the opened check: its resolved item, wait, or failure to read the checklist. */
export type CheckStageChecklist =
  | { state: "ready"; item?: ChecklistItem }
  | { state: "pending" }
  | { state: "failed"; error: unknown; retry: () => void };

const isImagePath = (path: string | null | undefined) => !!path && isImage(path);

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
}: {
  target: ChecklistViewerTarget & { item: string };
  checklist: CheckStageChecklist;
  projectId?: string;
  presentation?: "pane" | "panel";
  showTitle?: boolean;
}) {
  const { t, i18n } = useTranslation("reader");
  const narrow = useNarrow();

  // The address alone says which point of the check is shown (`seq`: just after that event, as a past row or a chosen
  // verdict names it). The stage is mounted per check, so moving between points of one check keeps its history pane as
  // the reader left it and the last read on screen until the next arrives.
  const historyRead = useCheckItemHistory(target.task, target.item, target.seq, true);

  const verdicts = historyRead.data?.verdicts ?? [];
  const now = historyRead.data?.now ?? null;
  const [historyOpen, setHistoryOpen] = useState<boolean>(!!target.seq);
  const { initial, note } = useViewerReading();
  const [subjectPosition, setSubjectPosition] = useState(initial?.checkSubject);
  const selectSubject = (position: CheckSubjectPosition) => {
    setSubjectPosition(position);
    note({ checkSubject: position });
  };

  const checklistItem = checklist.state === "ready" ? checklist.item : undefined;

  // The server sends only the results the checklist counted, so a verdict's place is its number as every list of checks shows it.
  const reversedVerdicts = useMemo(
    () => verdicts.map((v, idx) => ({ verdict: v, round: idx + 1 })).reverse(),
    [verdicts],
  );

  // The server's checklist fold says where the item stands now and where it stood at the opened point; the stage shows
  // the opened point (now when none), and says so whenever that is not the item now.
  const entryOf = (seq: number | null | undefined) => reversedVerdicts.find(entry => entry.verdict.seq === seq) ?? null;
  const latestEntry = entryOf(now?.verdict);
  const pointStanding = historyRead.data?.asOf ?? null;
  const activeEntry = pointStanding ? entryOf(pointStanding.verdict) : latestEntry;
  const shownStatus = pointStanding?.status ?? now?.status;
  const isPastVerdict = activeEntry !== latestEntry || shownStatus !== now?.status;
  // The header and history rail keep the last read while another point loads; the detail body shows only once the
  // addressed point's verdict and the checklist the detail is drawn from are both ready.
  const detailReady = historyRead.data !== undefined && !historyRead.isPlaceholderData && checklist.state === "ready";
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

  const pairedComparison = useMemo(() => {
    if (!activeEntry) return null;
    const idx = verdicts.findIndex(v => v.seq === activeEntry.verdict.seq);
    if (idx < 0) return null;
    const current = verdicts[idx]!;
    if (current.kind === "ng") {
      const immediateOk = verdicts[idx + 1]?.kind === "ok" ? verdicts[idx + 1]! : null;
      const addressedOk = verdicts
        .slice(idx + 1)
        .find(
          v =>
            v.kind === "ok" &&
            current.addressedBy.some(a => v.subjects.some(s => s.deliverable === a.deliverable && s.version === a.version)),
        ) ?? null;
      const nextOk = addressedOk ?? immediateOk;
      if (!nextOk) return null;
      return { ng: current, ngRound: idx + 1, ok: nextOk, okRound: verdicts.indexOf(nextOk) + 1, addressed: !!addressedOk };
    }
    for (let i = idx - 1; i >= 0; i--) {
      if (verdicts[i]!.kind === "ng") {
        const prevNg = verdicts[i]!;
        const addressed = prevNg.addressedBy.some(
          a => current.subjects.some(s => s.deliverable === a.deliverable && s.version === a.version),
        );
        return { ng: prevNg, ngRound: i + 1, ok: current, okRound: idx + 1, addressed };
      }
      if (verdicts[i]!.kind === "ok") break;
    }
    return null;
  }, [activeEntry, verdicts]);

  const title = historyRead.data?.text || checklistItem?.text || target.item;
  const status = now?.status ?? "unchecked";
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
      <div className="flex min-h-0 flex-1 flex-col bg-surface p-4">
        <ReadFailure error={failure.error} what={failure.what} retry={failure.retry} size="region" />
      </div>
    );
  }

  const activeSubjects = activeEntry?.verdict.subjects ?? [];
  const subjectPositionForVerdict = subjectPosition?.verdict === activeEntry?.verdict.seq ? subjectPosition : undefined;
  const safeSubjectIdx = Math.min(subjectPositionForVerdict?.index ?? 0, Math.max(0, activeSubjects.length - 1));
  const activeSubject = activeSubjects[safeSubjectIdx] ?? null;

  // Match the preceding NG verdict's subject by deliverable ID so multi-subject NG->OK comparisons pair accurately.
  const matchedNgSubject =
    !isPastVerdict &&
    activeEntry?.verdict.kind === "ok" &&
    pairedComparison &&
    activeSubject
      ? (pairedComparison.ng.subjects.find(s => s.deliverable === activeSubject.deliverable) ?? null)
      : null;
  const canComparePairedNg =
    !!matchedNgSubject &&
    !!activeSubject &&
    matchedNgSubject.version !== activeSubject.version;

  const subjectTarget = activeSubject
    ? resolveCheckSubjectTarget(activeSubject, activeEntry, matchedNgSubject, canComparePairedNg)
    : null;

  const checkOverlay = activeSubject && activeEntry
    ? buildCheckSubjectOverlay({
        taskId: target.task,
        itemId: target.item ?? "",
        activeSubject,
        activeEntry,
        canComparePairedNg,
        pairedComparison,
        activeTextEvidence,
        okLabel: t("deliverable.verdictOk"),
      })
    : undefined;

  const inPanel = presentation === "panel";
  const useHistoryRail = !narrow && !inPanel && fitsRail;
  const wide = !!activeSubject;
  const showHeader = !!historyRead.data && (showTitle || hasHistory);
  const displayStatus = shownStatus ?? status;

  return (
    <div ref={stage} data-check-stage={`${target.task}/${target.item}`} className="flex min-h-0 flex-1 flex-col bg-surface text-ink">
      {/* Header stays full pane width (reading-column.ts) so the history toggle never shifts horizontally.
          When the surrounding sheet already shows this check's title, omit the header unless history is available. */}
      {showHeader && (
        <header
          data-check-header=""
          className={cn(
            "flex-none border-b border-line bg-surface px-pane",
            showTitle ? "py-2" : "py-1.5",
          )}
        >
          {/* The history button stays beside the title and the title wraps. On a phone the title takes its width first. */}
          <div className={cn("flex items-center gap-x-2 gap-y-1 narrow:flex-wrap", showTitle && "min-h-9")}>
            {showTitle && (
              <h2 className="m-0 min-w-0 text-base font-semibold text-ink text-balance wrap-anywhere narrow:text-sm">
                {title}
              </h2>
            )}

            {hasHistory && (
              <Button
                variant="quiet"
                data-check-history-toggle=""
                aria-expanded={historyOpen}
                onClick={() => setHistoryOpen(prev => !prev)}
                className={cn("touch-target-y ms-auto shrink-0", OPEN_TINT)}
              >
                <Icon name="history" className="size-3.5" />
                <span>{t("entries.history")}</span>
                <span className="tabular-nums text-muted">{verdicts.length}</span>
              </Button>
            )}
          </div>
        </header>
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

                {activeEntry ? (
                  <>
                    {/* Active verdict header */}
                    <div data-check-verdict-row="" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm font-semibold">
                          <VerdictSquare kind={activeEntry.verdict.kind} />
                          <span className={CHECK_TONE[activeEntry.verdict.kind]}>
                            {t("turns.checklist.timeline.nthResult", {
                              n: activeEntry.round,
                              what: t(activeEntry.verdict.kind === "ok" ? "deliverable.verdictOk" : "deliverable.verdictNg"),
                            })}
                          </span>
                        </span>
                        <time className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted" dateTime={activeEntry.verdict.at}>
                          {formatLogTime(activeEntry.verdict.at, i18n.language)}
                        </time>
                        {pairedComparison && activeEntry.verdict.kind === "ok" && !isPastVerdict && (
                          <Tag tone={pairedComparison.addressed ? "ok-tint" : undefined}>
                            {t(pairedComparison.addressed ? "deliverable.addressedByNg" : "deliverable.nextChecked")}
                          </Tag>
                        )}
                      </div>
                      {activeSubjects.length === 1 && activeSubject && (
                        <span className="min-w-0 truncate text-xs text-muted">
                          {activeSubject.name} · {t("deliverable.version", { n: activeSubject.version })}
                        </span>
                      )}
                    </div>

                    {/* Reason callout */}
                    {activeEntry.verdict.note && (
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
                            aria-pressed={idx === safeSubjectIdx}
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
                        key={`${subjectTarget.id}@${subjectTarget.version ?? ""}:${activeEntry.verdict.seq}`}
                        presentation="embedded"
                        target={{ ...subjectTarget, ...subjectPositionForVerdict?.view }}
                        checkOverlay={checkOverlay}
                        onFollow={openTaskLink}
                        onViewChange={(changes: DeliverableView) => selectSubject({
                          verdict: activeEntry.verdict.seq,
                          index: safeSubjectIdx,
                          view: { ...subjectPositionForVerdict?.view, ...changes },
                        })}
                      />
                    )}
                  </>
                ) : (
                  <div data-check-status-row={displayStatus} className="flex items-center gap-1.5 text-sm font-semibold">
                    {displayStatus === "ok" || displayStatus === "ng" ? (
                      <VerdictSquare kind={displayStatus} />
                    ) : (
                      <Icon name={CHECK_MARK[displayStatus]} aria-hidden="true" className={cn("size-4 shrink-0", CHECK_TONE[displayStatus])} />
                    )}
                    <span className={CHECK_TONE[displayStatus]}>{t(`turns.checklist.status.${displayStatus}`)}</span>
                  </div>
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

type CheckVerdict = ReturnType<(typeof checkItemHistory)["parse"]>["verdicts"][number];
type CheckSubject = CheckVerdict["subjects"][number];
type PairedCheckComparison = {
  ng: CheckVerdict;
  ngRound: number;
  ok: CheckVerdict;
  okRound: number;
  addressed: boolean;
};

function resolveCheckSubjectTarget(
  activeSubject: CheckSubject,
  activeEntry: { verdict: CheckVerdict; round: number } | null,
  matchedNgSubject: CheckSubject | null,
  canComparePairedNg: boolean,
): DeliverableViewerTarget {
  if (canComparePairedNg && matchedNgSubject) {
    return {
      kind: "deliverable",
      id: activeSubject.deliverable,
      version: activeSubject.version,
      mode: "compare",
      against: matchedNgSubject.version,
    };
  }
  const ngAreas = activeEntry
    ? collectAreaAnnotations([activeEntry.verdict], activeSubject.deliverable, "ng")
    : [];
  return {
    kind: "deliverable",
    id: activeSubject.deliverable,
    version: activeSubject.version,
    ...(ngAreas.length > 0 ? { mode: "whole" as const } : {}),
  };
}

function buildCheckSubjectOverlay({
  taskId,
  itemId,
  activeSubject,
  activeEntry,
  canComparePairedNg,
  pairedComparison,
  activeTextEvidence,
  okLabel,
}: {
  taskId: string;
  itemId: string;
  activeSubject: CheckSubject;
  activeEntry: { verdict: CheckVerdict; round: number };
  canComparePairedNg: boolean;
  pairedComparison: PairedCheckComparison | null;
  activeTextEvidence: ReturnType<typeof findTextEvidence>;
  okLabel: string;
}): CheckSubjectOverlay {
  const ngVerdictForArea = canComparePairedNg && pairedComparison
    ? pairedComparison.ng
    : activeEntry.verdict.kind === "ng"
      ? activeEntry.verdict
      : null;
  const ngAreasForLabel = (partLabel: string): MediaAnnotation[] =>
    ngVerdictForArea
      ? collectAreaAnnotations([ngVerdictForArea], activeSubject.deliverable, "ng", undefined, partLabel)
      : [];
  const hasAnyNgArea = ngVerdictForArea
    ? collectAreaAnnotations([ngVerdictForArea], activeSubject.deliverable, "ng").length > 0
    : false;
  const okMirrorForLabel = (partLabel: string): MediaAnnotation[] =>
    ngAreasForLabel(partLabel).map(a => ({
      ...a,
      id: `ok-${a.id}`,
      tone: "ok",
      label: okLabel,
    }));

  return {
    initialCompareWhole: canComparePairedNg && hasAnyNgArea ? true : undefined,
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
