import { useMemo } from "react";
import { create } from "zustand";
import { groupOf, type AutomationGroup } from "@/domain/automations";
import { deviceValue, jsonCodec, useDeviceValue } from "@/lib/device-storage";
import { openAutomation } from "./open";
import { useAutomationsInView } from "./data";
import type { Automation } from "./shape";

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

export function useAutomationListLayout() {
  const { automations, failed, retry } = useAutomationsInView();
  const closed = useDeviceValue(closedGroups);
  const revealed = useRevealedGroups();
  const groups = useMemo(() => {
    const by: Record<AutomationGroup, Automation[]> = { attention: [], on: [], rest: [] };
    for (const automation of automations ?? []) by[groupOf(automation)].push(automation);
    return (Object.keys(by) as AutomationGroup[]).filter(group => by[group].length).map(group =>
      ({ group, rows: by[group], open: !closed.includes(group) || revealed.has(group) }));
  }, [automations, closed, revealed]);
  const navigation = useMemo(() => ({
    ids: groups.flatMap(({ open, rows }) => open ? rows.map(automation => automation.id) : []),
    open: openAutomation,
  }), [groups]);
  return { automations, failed, retry, groups, navigation };
}
