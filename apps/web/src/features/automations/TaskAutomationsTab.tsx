import { useMemo, type ReactNode, type RefCallback } from "react";
import { useComposedRefs } from "radix-ui/internal";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { PaneBar } from "@/components/ui/detail-bar";
import { FilterMenu } from "@/components/ui/filter-menu";
import { GearButton } from "@/components/ui/gear-button";
import { PendingRegion, ReadFailure, useDimmed } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { NewsList } from "@/components/ui/news-list";
import { Seg } from "@/components/ui/tabs";
import { formatClock } from "@/domain/time";
import { CHANGE_HISTORY_DAY_PRESETS, dayFilterBounds } from "@/features/change-history/place";
import { DETAIL_WIDTH } from "@/features/change-history/widths";
import { BesideScopeSwitch } from "@/features/inbox/BesideScopeSwitch";
import type { BesideScope } from "@/features/inbox/beside-scope";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { useViewerReading, useViewerScroll } from "@/features/reader/viewer/reading";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { useNow } from "@/state/clock";
import { ResultFilter, TriggerFilter } from "./AutomationFilters";
import { AutomationLine, RunLine } from "./BesideRows";
import { useAutomationNames, useAutomationsBeside, useRunsBeside } from "./data";
import { describeAutomation, matchesAutomation, matchesResult } from "./filters";
import { openAutomations } from "./open";
import type { AutomationsPlace } from "./place";
import { RunDays } from "./RunDays";

type Period = typeof CHANGE_HISTORY_DAY_PRESETS[number];
/** What the tab shows and how each of its two lists is narrowed: the same beside every task, and found so on coming back from one opened. */
type Place = Pick<AutomationsPlace, "trigger" | "result"> & { list: "automations" | "runs"; state?: "on" | "off"; period?: Period };
const usePlace = create<Place>(() => ({ list: "automations" }));
const show = (patch: Partial<Place>) => usePlace.setState(patch);

/** The automations as a tab beside a task: the list of them, and the history of their runs. */
export function TaskAutomationsTab({ task }: { task: string }) {
  const { t } = useTranslation("automations");
  const { list } = usePlace();
  const attach = useViewerScroll(useViewerReading());
  const area = useComposedRefs<HTMLDivElement>(attach, measureScrollGutter);
  const List = list === "runs" ? Runs : Automations;
  return <div data-app-content="automations" className="flex min-h-0 flex-1 flex-col">
    <PaneBar>
      <div className={`mx-auto flex items-start gap-2 ${DETAIL_WIDTH.band}`}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <Seg label={t("list.views")} value={list} onChange={value => show({ list: value })}
            items={[["automations", t("list.tabList")], ["runs", t("runs.title")]]} />
          <BesideScopeSwitch task={task} content="automations" />
        </div>
        <GearButton data-automations-open-screen className="ms-auto flex-none" label={t("openScreen")} onClick={openAutomations} />
      </div>
    </PaneBar>
    <List task={task} area={area} />
  </div>;
}

type ListProps = { task: string; area: RefCallback<HTMLDivElement> };
/** What scrolls a list. Another scope's is read from its own top, once it is here. */
function ListArea({ scope, waiting, area, children }: Pick<ListProps, "area"> & { scope: BesideScope; waiting: boolean; children: ReactNode }) {
  const dim = useDimmed(waiting);
  return <div key={scope} ref={area} data-sheet-scroll className="min-h-0 flex-1 overflow-auto py-2 pb-8 scroll-gutter">
    <div className={cn("mx-auto", DETAIL_WIDTH.column, dim)}>{children}</div>
  </div>;
}
/** Stands where a list goes until it is read. */
function Unread({ error, retry }: { error: Error | null; retry: () => void }) {
  const { t } = useTranslation("automations");
  return error ? <ReadFailure what={t("list.failed")} error={error} retry={retry} /> : <PendingRegion pending shape="rows" />;
}
const FILTERS = "mb-2 flex flex-wrap items-center gap-2";

function Automations({ task, area }: ListProps) {
  const { t } = useTranslation("automations");
  const { state, trigger } = usePlace();
  const { automations, scope, waiting, error, retry } = useAutomationsBeside(task), at = { scope, waiting, area };
  const facts = useMemo(() => (automations ?? []).map(item => describeAutomation(t, item)), [automations, t]);
  const matching = (place: Pick<Place, "state" | "trigger">) => facts.filter(item =>
    (!place.state || item.automation.enabled === (place.state === "on")) && matchesAutomation(item, { tab: "list", trigger: place.trigger }, ""));
  const shown = matching({ state, trigger });
  if (!automations) return <ListArea {...at}><Unread error={error} retry={retry} /></ListArea>;
  if (!automations.length) return <ListArea {...at}><Message tone="empty" size="region" title={t(scope === "task" ? "taskTab.empty" : scope === "project" ? "taskTab.emptyProject" : "empty.title")} /></ListArea>;
  return <ListArea {...at}>
    <div className={FILTERS}>
      <FilterMenu name="state" label={t("filter.stage.state")} current={state ?? ""} active={!!state} onChange={value => show({ state: value || undefined })}
        choices={[{ value: "", name: t("filter.all"), count: matching({ trigger }).length },
          ...(["on", "off"] as const).map(value => ({ value, name: t(`mark.${value}`), count: matching({ trigger, state: value }).length }))]} />
      <TriggerFilter current={trigger} countFor={value => matching({ state, trigger: value }).length} onChange={value => show({ trigger: value })} />
    </div>
    {shown.length ? <NewsList key={`${state ?? ""} ${trigger ?? ""}`} deps={[automations]}>
      <ul className="m-0 list-none p-0">{shown.map(({ automation }) =>
        <AutomationLine key={automation.id} automation={automation} switched onOpen={() => openInboxAutomationRun(task, automation.id)} />)}</ul>
    </NewsList>
      : <Message tone="empty" size="region" title={t("list.noMatches")} secondary={{ label: t("list.clearFilters"), run: () => show({ state: undefined, trigger: undefined }) }} />}
  </ListArea>;
}

function Runs({ task, area }: ListProps) {
  const { t } = useTranslation(["automations", "changes"]);
  const { result, period } = usePlace(), now = useNow();
  const { data, scope, waiting, error, refetch } = useRunsBeside(task), runs = data?.runs, at = { scope, waiting, area }, names = useAutomationNames();
  if (!runs) return <ListArea {...at}><Unread error={error} retry={() => void refetch()} /></ListArea>;
  const inPeriod = (each: Period | undefined) => {
    const { from = -Infinity, to = Infinity } = dayFilterBounds(each, now);
    return runs.filter(run => Date.parse(run.at) >= from && Date.parse(run.at) < to);
  };
  const within = inPeriod(period), shown = within.filter(run => matchesResult(run, result));
  if (!runs.length) return <ListArea {...at}><Message tone="empty" size="region" title={t(scope === "task" ? "taskTab.noRuns" : scope === "project" ? "taskTab.noRunsProject" : "runs.empty")} /></ListArea>;
  return <ListArea {...at}>
    <div className={FILTERS}>
      <ResultFilter current={result} runs={within} onChange={value => show({ result: value })} />
      <FilterMenu name="period" label={t("filter.stage.period")} current={period ?? ""} active={!!period} onChange={value => show({ period: value || undefined })}
        choices={[{ value: "", name: t("filter.all") }, ...CHANGE_HISTORY_DAY_PRESETS.map(value => ({ value, name: t(`changes:filters.dayPreset.${value}`) }))]} />
    </div>
    {shown.length ? <RunDays runs={shown} directory row={run =>
      <RunLine runs={[run]} time={formatClock(run.at)} name={names.get(run.automationId) ?? run.automationId} onOpen={() => openInboxAutomationRun(task, run.automationId, run.number)} />} />
      : <Message tone="empty" size="region" title={t("runs.emptyFiltered")} secondary={{ label: t("list.clearFilters"), run: () => show({ result: undefined, period: undefined }) }} />}
  </ListArea>;
}
