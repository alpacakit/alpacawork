import { useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AnalysisListOrder } from "@alpacawork/contract/analysis-place";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { useTypingPause } from "@/components/ui/typing-pause";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { ColumnName, usd } from "./CompareParts";
import { PageTail, RowId } from "./DetailRows";
import { instant } from "./format";
import { ARRANGED, NOT_ARRANGED, SEARCHED, useKept, type Arranged } from "./kept";
import { OpenMark, PRESS_ROW } from "./parts";
import type { Reading } from "./swap";
import { Shown } from "./today";

/** How the list of tasks in the open detail is put in order and searched, until the detail is closed (`forgetLayer`). */
export function useArranged() {
  const [arranged, set] = useKept<Arranged>(ARRANGED, NOT_ARRANGED);
  return { ...arranged, set: (change: Partial<Arranged>) => set({ ...arranged, ...change }) };
}

/** What every row of a list of tasks says besides what the list was opened for. */
type TaskRow = { id: string; title: string; finishedAt: string | null; doneAt?: string; cost: number | null };

/**
 * The tasks behind one number, whichever list the server answered with: a search over a long one, and each task's ID and
 * title, the day it ended (`days`: not where every one ended on the same day), what the list was opened for (`amount`) and
 * its cost (`cost`: its name; none where the list was opened for it). A press on a column's name puts the most first; the pages come in that order.
 */
export function TaskList<Row extends TaskRow>({ query, rows, total, zone, days, amount, cost, note, arranged }: {
  query: Parameters<typeof PageTail>[0]["query"] & Pick<Reading, "behind">; rows: Row[]; total: number; zone: string; days: boolean; arranged: ReturnType<typeof useArranged>;
  /** `sorted`: the list comes with the most of it first; an outcome has no such order. */
  amount?: { label: string; sorted: boolean; cell: (row: Row) => ReactNode }; cost: string | null; note?: (row: Row) => ReactNode;
}) {
  const { t } = useTranslation("analysis");
  const { text, set } = arranged, order: AnalysisListOrder = arranged.order ?? (amount?.sorted ? "value" : "day");
  // Once there, the field stays: what it finds may be few enough to need none.
  const [searched, setSearched] = useState(false);
  if (!searched && (total > SEARCHED || text)) setSearched(true);
  const columns: { key: AnalysisListOrder; label: string; sorted: boolean; cell: (row: Row) => ReactNode; look?: string }[] = [
    ...days ? [{ key: "day" as const, label: t("list.day"), sorted: true, look: "text-soft", cell: ({ finishedAt, doneAt }: Row) => {
      const at = finishedAt ?? doneAt;
      return at ? instant(at, zone).split(" ")[0] : "";
    } }] : [],
    ...amount ? [{ key: "value" as const, look: "font-semibold", ...amount }] : [],
    ...cost ? [{ key: "cost" as const, label: cost, sorted: true, look: amount?.sorted ? undefined : "font-semibold", cell: ({ cost }: Row) => usd(cost) }] : [],
  ];
  // Every line stands on the list's own columns, so the longest amount moves no line apart from the others. Where the
  // list is narrow, the title takes a line of its own over the rest, and the ID keeps its room beside the amounts.
  const line = "col-span-full grid grid-cols-subgrid";
  return <div className="@container/list" data-task-list>
    {searched && <TaskSearch text={text} onChange={next => set({ text: next })} />}
    {rows.length ? <>
      <div style={{ "--n": columns.length } as CSSProperties}
        className="mt-3 grid grid-cols-[auto_minmax(0,1fr)_repeat(var(--n),fit-content(8rem))_auto] gap-x-3 @max-pane-sm/list:grid-cols-[minmax(--spacing(12),1fr)_repeat(var(--n),fit-content(8rem))_auto]">
        <div className={cn(line, "items-end border-b border-line pb-1 text-xs text-soft")}>
          <span className="col-span-2 min-h-7 whitespace-nowrap content-center pointer-coarse:min-h-9 @max-pane-sm/list:col-span-1">{t("list.task")}</span>
          {columns.map(({ key, label, sorted }) => <span key={key} className="min-h-7 content-center text-end pointer-coarse:min-h-9">
            <ColumnName label={label} order={sorted && order === key ? "down" : undefined} onPress={sorted ? () => set({ order: key }) : undefined} /></span>)}
        </div>
        <Shown current={!query.isPlaceholderData && !query.behind} className={line}><ul className={line}>{rows.map(row => <li key={row.id} className={cn(line, "border-b border-line")}>
          <button type="button" data-unit-row={row.id}
            onClick={event => useViewStore.getState().openTask(row.id, { reader: true, returnTo: event.currentTarget })}
            className={cn(line, PRESS_ROW, "min-h-(--control) items-baseline gap-y-0.5 py-1.5 text-sm")}>
            <RowId id={row.id} />
            <span className="min-w-0 text-base @max-pane-sm/list:order-first @max-pane-sm/list:col-span-full">
              <span dir="auto" className="block truncate">{row.title}</span>
              {note && <span className="block text-xs text-soft">{note(row)}</span>}
            </span>
            {columns.map(({ key, cell, look }) => <span key={key} className={cn("text-end whitespace-nowrap tabular-nums", look)}>{cell(row)}</span>)}
            <OpenMark />
          </button>
        </li>)}</ul></Shown>
      </div>
      <PageTail query={query} total={total} shown={rows.length} />
    </> : <p className="mt-4 text-soft">{t(text ? "compare.noChoice" : "list.empty")}</p>}
  </div>;
}

/** Finds a task of the list by its ID or title, over every page of it. */
function TaskSearch({ text, onChange }: { text: string; onChange: (text: string) => void }) {
  const { t } = useTranslation("analysis");
  const [words, setWords] = useState(text);
  const typing = useTypingPause(value => onChange(value.trim()));
  return <div className="relative mt-3 flex max-w-sm items-center">
    <Icon name="search" className="pointer-events-none absolute start-2.5 size-4 text-soft" />
    <Input type="search" value={words} maxLength={200} placeholder={t("list.search")} aria-label={t("list.search")} className="ps-8"
      onChange={event => { setWords(event.target.value); typing.changed(event); }} onCompositionStart={typing.compositionStarted}
      onCompositionEnd={event => { typing.compositionEnded(); setWords(event.currentTarget.value); typing.settle(event.currentTarget.value); }} />
  </div>;
}
