import { useMemo } from "react";
import { groupOf, type AutomationGroup } from "@/domain/automations";
import { deviceValue, jsonCodec, useDeviceValue } from "@/lib/device-storage";
import { openAutomation } from "./open";
import { useAutomationsInView } from "./data";
import type { Automation } from "./shape";

const closedGroups = deviceValue<AutomationGroup[]>("alpacawork.automationGroups",
  jsonCodec(value => Array.isArray(value) ? value.filter(group => group === "attention" || group === "on" || group === "rest") : null), []);

export function toggleAutomationGroup(group: AutomationGroup) {
  const closed = closedGroups.get();
  closedGroups.set(closed.includes(group) ? closed.filter(each => each !== group) : [...closed, group]);
}

export function useAutomationListLayout() {
  const { automations, failed, retry } = useAutomationsInView();
  const closed = useDeviceValue(closedGroups);
  const groups = useMemo(() => {
    const by: Record<AutomationGroup, Automation[]> = { attention: [], on: [], rest: [] };
    for (const automation of automations ?? []) by[groupOf(automation)].push(automation);
    return (Object.keys(by) as AutomationGroup[]).filter(group => by[group].length).map(group =>
      ({ group, rows: by[group], open: !closed.includes(group) }));
  }, [automations, closed]);
  const navigation = useMemo(() => ({
    ids: groups.flatMap(({ open, rows }) => open ? rows.map(automation => automation.id) : []),
    open: openAutomation,
  }), [groups]);
  return { automations, failed, retry, groups, navigation };
}
