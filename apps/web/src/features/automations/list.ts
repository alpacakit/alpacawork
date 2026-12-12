import { useTranslation } from "react-i18next";
import { useViewStore } from "@/state/view-store";
import { useMemo } from "react";
import { create } from "zustand";
import { groupOf, type AutomationGroup } from "@/domain/automations";
import { deviceValue, jsonCodec, useDeviceValue } from "@/lib/device-storage";
import { openAutomation } from "./open";
import { useAllRuns, useAutomationsInView } from "./data";
import { describeAutomation, matchesAutomation, matchesResult, type AutomationFacts } from "./filters";
import { automationsHome, type AutomationsPlace } from "./place";

const closedGroups = deviceValue<AutomationGroup[]>("alpacawork.automationGroups",
  jsonCodec(value => Array.isArray(value) ? value.filter(group => group === "attention" || group === "on" || group === "rest") : null), []);

// Revealing the selected row opens its fold for this visit, with the saved preference intact.
const useRevealedGroups = create<ReadonlySet<AutomationGroup>>(() => new Set());

export function revealAutomationGroup(group: AutomationGroup) {
  if (closedGroups.get().includes(group))
    useRevealedGroups.setState(revealed => new Set(revealed).add(group), true);
}

export function toggleAutomationGroup(group: AutomationGroup, open: boolean) {
  const closed = closedGroups.get();
  if (open) {
    useRevealedGroups.setState(revealed => new Set([...revealed].filter(each => each !== group)), true);
    if (!closed.includes(group)) closedGroups.set([...closed, group]);
  } else closedGroups.set(closed.filter(each => each !== group));
}

export function useAutomationListLayout(explicitPlace?: AutomationsPlace) {
  const { t } = useTranslation("automations");
  const activePlace = useViewStore(state => state.automations);
  const query = useViewStore(state => state.query.trim().toLowerCase());
  const place = explicitPlace ?? activePlace ?? automationsHome;
  const search = explicitPlace || activePlace ? query : "";
  const { automations, failed, retry } = useAutomationsInView();
  const closed = useDeviceValue(closedGroups);
  const revealed = useRevealedGroups();
  const facts = useMemo(() => (automations ?? []).map(automation => describeAutomation(t, automation)), [automations, t]);
  const shown = useMemo(() => facts.filter(item => matchesAutomation(item, place, search)), [facts, place, search]);
  const groups = useMemo(() => {
    const by: Record<AutomationGroup, AutomationFacts[]> = { attention: [], on: [], rest: [] };
    for (const item of shown) by[groupOf(item.automation)].push(item);
    return (Object.keys(by) as AutomationGroup[]).filter(group => by[group].length).map(group =>
      ({ group, rows: by[group], open: !closed.includes(group) || revealed.has(group) }));
  }, [shown, closed, revealed]);
  const navigation = useMemo(() => ({
    ids: groups.flatMap(({ open, rows }) => open ? rows.map(item => item.automation.id) : []),
    open: openAutomation,
  }), [groups]);
  return { automations, failed, retry, facts, shown, groups, navigation, query: search };
}

/** The run list follows the same project, filter and search choices in the table and the side panel. */
export function useListedRuns(place: AutomationsPlace, { automations, shown }: ReturnType<typeof useAutomationListLayout>) {
  const project = useViewStore(state => state.project);
  const named = useMemo(() => new Map(shown.map(item => [item.automation.id, item.automation])), [shown]);
  const ids = useMemo(() => automations && project === null && shown.length === automations.length ? null
    : [...named.keys()], [automations, named, project, shown.length]);
  const runs = useAllRuns(project, ids, !!automations);
  const all = runs.data?.filter(run => named.has(run.automationId));
  const filtered = all?.filter(run => matchesResult(run, place.result));
  return { runs, named, all, filtered };
}
