import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { Tag } from "@/components/ui/tag";
import { formatLogTime } from "@/domain/time";
import { AppScopeSwitch } from "@/features/inbox/AppScopeSwitch";
import { openInboxAutomationRun, showAllInTab } from "@/features/inbox/state";
import { useViewerReading, useViewerScroll } from "@/features/reader/viewer/reading";
import { useWidthBucket } from "@/lib/element-width";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { AutomationMark, AutomationScopeTile, LIST_ROW, ROW_COVER } from "./AutomationMark";
import { AutomationToggle } from "./AutomationToggle";
import { useOlderRuns, useTaskAutomations, type AutomationRuns } from "./data";
import { describeAutomation } from "./filters";
import { RunMark } from "./RunParts";
import type { ListedAutomation, Run } from "./shape";
import { runWords } from "./words";

/** Two columns stand side by side once each has room for a run's line and its time. */
const TWO_COLUMNS = 680;

/** The automations as a tab beside a task: those that belong with it and the tasks below it, or every one, each with its own latest runs. */
export function TaskAutomationsTab({ task, all }: { task: string; all: boolean }) {
  const pane = useRef<HTMLDivElement>(null);
  const wide = useWidthBucket(pane, width => width >= TWO_COLUMNS, { ignoreZero: true });
  return <div ref={pane} data-app-content="automations" className="@container flex min-h-0 flex-1 flex-col">
    <div ref={measureScrollGutter} className="flex-none overflow-hidden border-b border-line py-2 scroll-gutter-ground">
      <AppScopeSwitch task={task} kind="app-automations" all={all} />
    </div>
    <Scroller key={all ? "all" : task}><Automations task={task} all={all} wide={wide} /></Scroller>
  </div>;
}

function Scroller({ children }: { children: ReactNode }) {
  const attach = useViewerScroll(useViewerReading());
  const area = useComposedRefs<HTMLDivElement>(attach, measureScrollGutter);
  return <div ref={area} data-sheet-scroll className="min-h-0 flex-1 overflow-auto pt-1 pb-8 scroll-gutter">{children}</div>;
}

function Automations({ task, all, wide }: { task: string; all: boolean; wide: boolean }) {
  const { t } = useTranslation("automations");
  const { rows, error, retry } = useTaskAutomations(task, all);
  const { initial, note } = useViewerReading();
  const [unfolded, setUnfolded] = useState(initial?.unfolded ?? []);
  const unfold = (id: string) => {
    const next = [...unfolded, id];
    setUnfolded(next);
    note({ unfolded: next });
  };
  if (!rows) return error ? <ReadFailure what={t("list.failed")} error={error} retry={retry} /> : <PendingRegion pending shape="rows" />;
  if (!rows.length) return all ? <Message tone="empty" size="region" title={t("empty.title")} />
    : <Message tone="empty" size="region" title={t("taskTab.empty")}
      secondary={{ label: t("taskTab.showAll"), run: () => showAllInTab(task, "app-automations", true) }} />;
  return <div className="flex items-start gap-8">{(wide ? twoColumns(rows) : [rows]).map((column, at) =>
    <ul key={at} className="m-0 min-w-0 flex-1 list-none p-0">{column.map(row => <Group key={row.automation.id} task={task} all={all} open={unfolded.includes(row.automation.id)} onUnfold={() => unfold(row.automation.id)} {...row} />)}</ul>)}</div>;
}

/** Read down the left column, then the right: the list is cut where the taller column is shortest. */
function twoColumns(rows: readonly AutomationRuns[]): (readonly AutomationRuns[])[] {
  const lines = rows.map(row => 2 + row.runs.length + Number(row.more)), all = lines.reduce((sum, count) => sum + count, 0);
  let cut = rows.length, least = all, left = 0;
  lines.forEach((count, at) => {
    left += count;
    const taller = Math.max(left, all - left);
    if (taller < least) [cut, least] = [at + 1, taller];
  });
  return [rows.slice(0, cut), rows.slice(cut)].filter(column => column.length);
}

function Group({ task, all, open, onUnfold, automation, runs, more }: AutomationRuns & { task: string; all: boolean; open: boolean; onUnfold: () => void }) {
  const { t } = useTranslation("automations");
  const group = useRef<HTMLLIElement>(null), pressed = useRef(false);
  const older = useOlderRuns(automation.id, all ? null : task, open);
  const answer = !open ? null : older.data ? "read" : older.error ? "failed" : null, shown = runs.length;
  // The pressed button is gone once its answer stands: the first older run, or the retry, takes its focus.
  useEffect(() => {
    if (!answer || !pressed.current) return;
    if (answer === "read") pressed.current = false;
    if (document.activeElement !== document.body) return;
    const next = answer === "read" ? group.current?.querySelectorAll<HTMLElement>("[data-automation-run] button")[shown]
      : [...group.current?.querySelectorAll<HTMLElement>("button") ?? []].at(-1);
    next?.focus({ preventScroll: true });
  }, [answer, shown]);
  return <li ref={group} data-automation-group={automation.id} className="border-b border-line py-2 last:border-b-0">
    <AutomationHead automation={automation} showProject={all} idle={!runs.length} onOpen={() => openInboxAutomationRun(task, automation.id)} />
    {runs.length > 0 && <ul className="m-0 list-none p-0">{(open && older.data || runs).map(run =>
      <RunLine key={run.number} run={run} onOpen={() => openInboxAutomationRun(task, automation.id, run.number)} />)}</ul>}
    {more && !(open && older.data) && (older.error
      ? <ReadFailure what={t("runs.failed")} error={older.error} retry={() => older.refetch()} />
      : <Button type="button" variant="quiet" size="small" data-automation-older aria-busy={open} className="ms-4 text-muted aria-busy:opacity-38"
        onClick={() => { pressed.current = true; if (!open) onUnfold(); }}>{t("taskTab.older")}</Button>)}
  </li>;
}

function AutomationHead({ automation, showProject, idle, onOpen }: {
  automation: ListedAutomation; showProject: boolean; idle: boolean; onOpen: () => void;
}) {
  const { t } = useTranslation("automations");
  const meta = useId();
  return <div data-automation-row={automation.id} className={cn(LIST_ROW, "flex items-center gap-2 py-1 before:hidden hover:bg-hover")}>
    <div className="min-w-0 flex-1">
      <div className="flex min-w-0 items-center gap-2">
        <button type="button" aria-describedby={meta} onClick={onOpen} title={automation.name}
          className={cn("min-w-0 truncate text-start text-base font-semibold", ROW_COVER, automation.enabled ? "text-ink" : "text-muted")}>{automation.name}</button>
        <AutomationMark automation={automation} listed />
      </div>
      <div id={meta} className="flex min-w-0 items-baseline gap-2 text-xs text-muted">
        {showProject && <AutomationScopeTile project={automation.project} />}
        <span className="min-w-0 truncate">{describeAutomation(t, automation).label}</span>
        {idle && <span data-automation-not-run className="ms-auto flex-none">{t("taskTab.notRun")}</span>}
      </div>
    </div>
    <div className="relative z-1 flex w-8 flex-none justify-end"><AutomationToggle automation={automation} variant="row" /></div>
  </div>;
}

function RunLine({ run, onOpen }: { run: Run; onOpen: () => void }) {
  const { t, i18n } = useTranslation("automations");
  const words = runWords(t, run);
  return <li data-automation-run={`${run.automationId}:${run.number}`}
    className={cn(LIST_ROW, "flex min-h-7 items-center gap-2 before:hidden hover:bg-hover narrow:min-h-11")}>
    <RunMark run={run} />
    <button type="button" onClick={onOpen} title={words}
      className={cn("min-w-0 flex-1 truncate text-start text-sm", ROW_COVER, run.state === "failed" ? "text-error" : run.state === "skipped" ? "text-muted" : "text-ink")}>{words}</button>
    {run.kind === "trial" && <Tag data-automation-trial>{t("origin.trial")}</Tag>}
    <time dateTime={run.at} className="flex-none text-xs text-muted tabular-nums">{formatLogTime(run.at, i18n.language)}</time>
  </li>;
}
