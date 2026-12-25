import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AnalysisCheckSubject } from "@alpacawork/contract/analysis";
import type { ChecklistVerdictVersionRef } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { ReadFailure } from "@/components/ui/loadable";
import { openInboxCheck, openInboxDeliverable } from "@/features/inbox/state";
import { VersionChips } from "@/features/reader/turns/ChecklistDeliverableRefs";
import { CheckFolderTag } from "@/features/reader/turns/Checklist";
import { navigate } from "@/lib/history";
import { cn } from "@/lib/utils";
import { isNarrow, useViewStore } from "@/state/view-store";
import { instant, spanLabel } from "./format";
import { More } from "./OverviewParts";
import { normalizeDrill, type AnalysisPlace, type DrilldownSelection } from "./place";

export function detailDrill(place: AnalysisPlace, selection: DrilldownSelection) {
  const state = useViewStore.getState();
  if (state.analysis) state.showAnalysis({ ...(isNarrow() ? state.analysis : place), drill: normalizeDrill(selection) });
}

export function DetailHeading({ title, days, named, children }: {
  title: ReactNode; days: { from: string; to: string }; children?: ReactNode;
  /** A phone's sheet says this title over it already. */
  named?: boolean;
}) {
  return <header className="mb-4">
    <h3 className={cn("mb-1 break-words text-xl font-semibold", named && "narrow:hidden")}>{title}</h3>
    <p className="text-xs text-muted">{spanLabel(days.from, days.to)}</p>
    {children}
  </header>;
}

export function PageTail({ query }: { query: {
  error: Error | null; isFetchNextPageError: boolean; isFetchingNextPage: boolean;
  hasNextPage: boolean; isPlaceholderData: boolean; fetchNextPage: () => unknown;
} }) {
  // While the last answer stands for the next, so does whether it had more: the button's place does not come and go.
  const [more, setMore] = useState(query.hasNextPage);
  if (!query.isPlaceholderData && more !== query.hasNextPage) setMore(query.hasNextPage);
  return query.isFetchNextPageError
    ? <ReadFailure error={query.error} retry={() => void query.fetchNextPage()} />
    : query.isFetchingNextPage ? <RegionSkeleton shape="analysisRows" />
      : <More show={more} pending={query.isPlaceholderData} next={() => void query.fetchNextPage()} />;
}

/** The ID keeps the room of a four-digit one, so the titles of a list start on one edge. `note` stands under the title, where a narrow row has room for its words; `children` at the row's end, for a number. */
export function TaskLink({ task, title, note, event, children }: { task: string; title?: string; note?: ReactNode; event?: string; children?: ReactNode }) {
  return <button type="button" data-unit-row={task}
    className="flex min-h-10 w-full items-baseline gap-x-2 rounded-control py-2 text-start hover:bg-hover"
    onClick={e => useViewStore.getState().openTask(task, { reader: true, event, returnTo: e.currentTarget })}>
    <span className="min-w-[5ch] shrink-0 font-mono text-xs text-muted">{task}</span>
    {title && <span className="min-w-0 flex-1 break-words"><span dir="auto" className="block">{title}</span>{note && <span className="block text-xs text-soft">{note}</span>}</span>}{children}
  </button>;
}

/** Start a phone reader for a link from analysis and open its item in the same navigation step. */
export function openAnalysisItem(task: string, display: () => void) {
  navigate(() => {
    const state = useViewStore.getState();
    if (isNarrow() && (!state.reader.open || state.selected !== task)) {
      state.openTask(task, { reader: true });
    }
    display();
  });
}

function chip(version: string, role: ChecklistVerdictVersionRef["role"]): ChecklistVerdictVersionRef {
  const [deliverable, number] = version.split("@");
  return { version, deliverable: deliverable!, number: Number(number), name: "", role };
}

export function SubjectRow({ row, zone }: { row: AnalysisCheckSubject; zone: string }) {
  const { t } = useTranslation(["analysis", "reader"]);
  const refs = [...new Set(row.subject.map(pair => pair.before))].map(ref => chip(ref, "subject"))
    .concat(row.evidence.map(ref => chip(ref, "evidence")));
  return <li className="border-b border-line py-2">
    <TaskLink task={row.task} event={String(row.event)} title={row.text} note={row.folder && <CheckFolderTag path={row.folder} />}>
      <span className="shrink-0 text-xs text-muted">{row.item}</span>
    </TaskLink>
    <div className="mb-1 text-xs text-muted">{instant(row.at, zone)}{row.run && ` · ${row.run}`}</div>
    <VersionChips refs={refs} openVersion={ref => openAnalysisItem(row.task,
      () => openInboxDeliverable(row.task, ref.deliverable, { version: ref.number }))} />
    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
      {row.subject.map(pair => {
        const before = chip(pair.before, "subject");
        const after = pair.after && chip(pair.after, "subject");
        return <span key={pair.before} className="flex flex-wrap items-center gap-2">
          <span>{t(`analysis:overview.metric.${pair.status}`)}</span>
          {after && pair.status === "revisedOk" &&
            <Button type="button" variant="outline" onClick={() => openAnalysisItem(row.task, () => openInboxDeliverable(row.task, before.deliverable,
              { version: after.number, against: before.number, mode: "compare" }))}>
              {before.version} → {after.version}
            </Button>}
        </span>;
      })}
      <Button type="button" variant="quiet" onClick={() => openAnalysisItem(row.task, () => openInboxCheck(row.task, row.item, row.event))}>
        {t("analysis:overview.metric.history")}
      </Button>
    </div>
  </li>;
}
