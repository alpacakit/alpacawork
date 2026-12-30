import { useMemo } from "react";
import type { checkItemHistory, TaskChecklistView } from "@alpacawork/contract";
import type { ChecklistViewerTarget, DeliverableViewerTarget } from "@/domain/viewer-target";
import type { CheckSubjectPosition } from "@/state/history-step";
import type { CheckStageChecklist } from "./CheckStage";
import { useCheckItemHistory, useFrameDrawable } from "./deliverable-data";
import { collectAreaAnnotations } from "./deliverable-evidence";

type CheckHistory = ReturnType<(typeof checkItemHistory)["parse"]>;
export type CheckVerdict = CheckHistory["verdicts"][number];
export type CheckSubject = CheckVerdict["subjects"][number];
export type PairedCheckComparison = {
  ng: CheckVerdict;
  ngRound: number;
  ok: CheckVerdict;
  okRound: number;
  addressed: boolean;
};

function pairedComparisonOf(verdicts: readonly CheckVerdict[], seq: number | undefined): PairedCheckComparison | null {
  const idx = verdicts.findIndex(v => v.seq === seq);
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
}

/**
 * How a check stands now: its state and the Run checking it, both of one read. The checklist and the check's history are
 * read apart, so the one that knows the later event that counted says it. Only the checklist names who checks it: while
 * the history alone knows an event, that event ended the check it came from.
 */
export function checkNow(item: TaskChecklistView["groups"][number]["items"][number] | undefined, history: CheckHistory | undefined) {
  return item && (item.events.filter(event => !event.uncounted).at(-1)?.seq ?? 0) >= (history?.through ?? 0)
    ? { status: item.status, checking: item.checking }
    : { status: history?.now.status, checking: undefined };
}

/** What one point of a check shows: the verdict that stood then, and the deliverable looked at for it. */
export function checkPoint(history: CheckHistory | undefined, position: CheckSubjectPosition | undefined) {
  const verdicts = history?.verdicts ?? [];
  const now = history?.now ?? null;
  // The server sends only the results the checklist counted, so a verdict's place is its number as every list of checks shows it.
  const reversedVerdicts = verdicts.map((verdict, idx) => ({ verdict, round: idx + 1 })).reverse();
  // The server's checklist fold says where the item stands now and where it stood at the opened point; the stage shows
  // the opened point (now when none), and says so whenever that is not the item now.
  const entryOf = (seq: number | null | undefined) => reversedVerdicts.find(entry => entry.verdict.seq === seq) ?? null;
  const latestEntry = entryOf(now?.verdict);
  const pointStanding = history?.asOf ?? null;
  const activeEntry = pointStanding ? entryOf(pointStanding.verdict) : latestEntry;
  const shownStatus = pointStanding?.status ?? now?.status;
  const isPastVerdict = activeEntry !== latestEntry || shownStatus !== now?.status;
  const pairedComparison = pairedComparisonOf(verdicts, activeEntry?.verdict.seq);

  const activeSubjects = activeEntry?.verdict.subjects ?? [];
  const subjectPosition = position?.verdict === activeEntry?.verdict.seq ? position : undefined;
  const subjectIdx = Math.min(subjectPosition?.index ?? 0, Math.max(0, activeSubjects.length - 1));
  const activeSubject = activeSubjects[subjectIdx] ?? null;

  // Match the preceding NG verdict's subject by deliverable ID so multi-subject NG->OK comparisons pair accurately.
  const matchedNgSubject = !isPastVerdict && activeEntry?.verdict.kind === "ok" && pairedComparison && activeSubject
    ? pairedComparison.ng.subjects.find(s => s.deliverable === activeSubject.deliverable) ?? null
    : null;
  const canComparePairedNg = !!matchedNgSubject && matchedNgSubject.version !== activeSubject?.version;
  const ngVerdictForArea = canComparePairedNg ? pairedComparison!.ng
    : activeEntry?.verdict.kind === "ng" ? activeEntry.verdict : null;
  const hasNgArea = !!activeSubject && !!ngVerdictForArea
    && collectAreaAnnotations([ngVerdictForArea], activeSubject.deliverable, "ng").length > 0;

  const subjectTarget: DeliverableViewerTarget | null = activeSubject && {
    kind: "deliverable",
    id: activeSubject.deliverable,
    version: activeSubject.version,
    ...(canComparePairedNg ? { mode: "compare", against: matchedNgSubject!.version } : hasNgArea ? { mode: "whole" } : {}),
    ...subjectPosition?.view,
  };

  return {
    verdicts, now, reversedVerdicts, latestEntry, activeEntry, shownStatus, isPastVerdict, pairedComparison,
    activeSubjects, subjectPosition, subjectIdx, activeSubject, subjectTarget, canComparePairedNg, ngVerdictForArea,
    /** An NG area lies on the whole picture, so the comparison opens on that. */
    compareWhole: canComparePairedNg && hasNgArea ? true : undefined,
  };
}

/**
 * The reads one opened check is drawn from, for its stage and for the place that goes on to it. `drawable`: its verdict,
 * its checklist and the deliverable looked at are all here, so its detail is drawn once and nothing in it moves after.
 */
export function useCheckReading(target: ChecklistViewerTarget, checklist: CheckStageChecklist["state"], position: CheckSubjectPosition | undefined) {
  const historyRead = useCheckItemHistory(target.task, target.item ?? "", target.seq, true);
  const point = useMemo(() => checkPoint(historyRead.data, position), [historyRead.data, position]);
  const addressed = historyRead.data !== undefined && !historyRead.isPlaceholderData && checklist === "ready";
  const subject = point.subjectTarget;
  const framed = useFrameDrawable(addressed && subject
    ? { id: subject.id, version: subject.version, against: subject.against, part: subject.part, show: subject.mode }
    : null, { reviews: false, compareWhole: point.compareWhole });
  return { historyRead, point, addressed, drawable: addressed && framed };
}
