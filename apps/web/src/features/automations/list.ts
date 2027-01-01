import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useViewStore } from "@/state/view-store";
import { useMemo } from "react";
import { create } from "zustand";
import { groupOf, type AutomationGroup } from "@/domain/automations";
import { deviceValue, jsonCodec, useDeviceValue } from "@/lib/device-storage";
import { openListedAutomation } from "@/features/inbox/state";
import { useAutomationsInView } from "./data";
import { describeAutomation, matchesAutomation, type AutomationFacts } from "./filters";
import { automationsHome, type AutomationsPlace } from "./place";

/** The square before a group's name. The group asking for a look is the person's turn; its rows say which of them failed. */
export const GROUP_MARK: Record<AutomationGroup, string> = { attention: "bg-turn", on: "bg-accent", rest: "bg-muted" };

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

/** Rows in their groups, each open or folded as the person left it. */
function useGrouped(rows: readonly AutomationFacts[]) {
  const closed = useDeviceValue(closedGroups);
  const revealed = useRevealedGroups();
  return useMemo(() => {
    const by: Record<AutomationGroup, AutomationFacts[]> = { attention: [], on: [], rest: [] };
    for (const item of rows) by[groupOf(item.automation)].push(item);
    return (Object.keys(by) as AutomationGroup[]).filter(group => by[group].length).map(group =>
      ({ group, rows: by[group], open: !closed.includes(group) || revealed.has(group) }));
  }, [rows, closed, revealed]);
}

export function useAutomationFacts() {
  const { t } = useTranslation("automations");
  const { automations, failed, retry } = useAutomationsInView();
  return { automations, failed, retry, facts: useMemo(() => (automations ?? []).map(automation => describeAutomation(t, automation)), [automations, t]) };
}

/** Every automation in view, in the same groups wherever they are listed. */
export function useAutomationGroups() {
  const { facts, ...read } = useAutomationFacts();
  return { ...read, groups: useGrouped(facts) };
}

/** The automations as `stand` narrows them; without one, as the face does, or all of them where another face is shown. */
export function useAutomationListLayout(stand?: { place: AutomationsPlace; query: string }) {
  const facePlace = useViewStore(state => state.automations), faceQuery = useViewStore(state => state.query);
  const { place, query } = stand ?? (facePlace ? { place: facePlace, query: faceQuery } : { place: automationsHome, query: "" });
  const search = query.trim().toLowerCase();
  const { automations, failed, retry, facts } = useAutomationFacts();
  const shown = useMemo(() => facts.filter(item => matchesAutomation(item, place, search)), [facts, place, search]);
  const groups = useGrouped(shown);
  const navigation = useMemo(() => ({
    ids: groups.flatMap(({ open, rows }) => open ? rows.map(item => item.automation.id) : []),
    open: openListedAutomation,
  }), [groups]);
  return { automations, failed, retry, facts, shown, groups, navigation, query: search };
}

/** Whether calls from outside start it. Those that arrive together are one run, so what is counted of it is the calls. */
export const takesCalls = ({ on }: Pick<AutomationFacts, "on">) => on.some(({ event }) => event === "signal");

/** How often it has been started, in the unit it is counted in: calls received, or runs. */
export const startsText = (t: TFunction<"automations">, item: Pick<AutomationFacts, "on">, count: number): string =>
  t(takesCalls(item) ? "runs.received" : "list.runs", { count });
