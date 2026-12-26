import { useMemo } from "react";
import { create } from "zustand";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import type { AppWideContent } from "@/features/inbox/only-this-task";
import { changeHistoryHome, changeHistoryPlace, type ChangeHistoryPlace } from "./place";

/** What was searched and chosen in a tab beside a task: it stays so from tab to tab and task to task. The change that is open is the tab's own, in its address. */
const useTabFilters = create<Record<string, ChangeHistoryPlace>>(() => ({}));

export type ChangesContent = Exclude<AppWideContent, "automations">;
export const CHANGES_TAB = "changes";
export const groupTabPlace = (group: number) => `group-${group}` as const;

export function useTabPlace(content: ChangesContent, seq: number | undefined): ChangeHistoryPlace {
  const filters = useTabFilters((kept) => kept[content]) ?? changeHistoryHome;
  return useMemo(() => changeHistoryPlace({ ...filters, seq }), [filters, seq]);
}

/** The change open in the tab standing beside the task, whose row its card marks. */
export const useOpenedBeside = (task: string, content: ChangesContent): number | undefined =>
  useVisibleTaskTab(task, (ref) =>
    (ref.kind === "app-group" && groupTabPlace(ref.group) === content || ref.kind === "app-changes" && content === CHANGES_TAB) ? ref.seq : undefined).value;

export const updateTabFilters = (content: ChangesContent, patch: Omit<Partial<ChangeHistoryPlace>, "seq">) =>
  useTabFilters.setState((kept) => ({ [content]: changeHistoryPlace({ ...kept[content], ...patch }) }));
