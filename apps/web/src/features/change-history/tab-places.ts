import { create } from "zustand";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import type { AppWideContent } from "@/features/inbox/beside-scope";
import { changeHistoryHome, changeHistoryPlace, type ChangeHistoryPlace } from "./place";

/** What was searched and chosen in a tab beside a task: it stays so from tab to tab and task to task. */
const useTabFilters = create<Record<string, ChangeHistoryPlace>>(() => ({}));

export type ChangesContent = Exclude<AppWideContent, "automations">;
export const CHANGES_TAB = "changes";
export const groupTabPlace = (group: number) => `group-${group}` as const;

export const useTabPlace = (content: ChangesContent): ChangeHistoryPlace => useTabFilters((kept) => kept[content]) ?? changeHistoryHome;

/** The change read on the desk, whose row every list of it marks. */
export const useOpenedChange = (desk: string | null): number | undefined =>
  useVisibleTaskTab(desk, (ref) => ref.kind === "change" ? ref.seq : undefined).value;

export const updateTabFilters = (content: ChangesContent, patch: Partial<ChangeHistoryPlace>) =>
  useTabFilters.setState((kept) => ({ [content]: changeHistoryPlace({ ...kept[content], ...patch }) }));
