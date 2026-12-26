import { useMemo } from "react";
import { create } from "zustand";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { onlyThisTask, useOnlyThisTask, type AppWideContent } from "@/features/inbox/OnlyThisTask";
import { changeHistoryHome, changeHistoryPlace, type ChangeHistoryPlace } from "./place";

/** What was searched and opened in a tab beside a task: another tab in between leaves it so. */
const useTabPlaces = create<{ filters: Record<string, ChangeHistoryPlace>; opened: Record<string, number | undefined> }>(() => ({ filters: {}, opened: {} }));

export type ChangesContent = Exclude<AppWideContent, "automations">;
export const CHANGES_TAB = "changes";
export const groupTabPlace = (group: number) => `group-${group}` as const;

/** What narrows the changes stays as chosen from task to task. A change opened among a task's alone is that task's, as another has none of them. */
const openedKey = (task: string, content: ChangesContent, only: boolean) => only ? `${content} ${task}` : content;

export function useTabPlace(task: string, content: ChangesContent): ChangeHistoryPlace {
  const key = openedKey(task, content, useOnlyThisTask(content));
  const filters = useTabPlaces((places) => places.filters[content]) ?? changeHistoryHome, seq = useTabPlaces((places) => places.opened[key]);
  return useMemo(() => changeHistoryPlace({ ...filters, seq }), [filters, seq]);
}

/** The change open in the tab standing beside the task, whose row its card marks. */
export function useOpenedBeside(task: string, content: ChangesContent): number | undefined {
  const { seq } = useTabPlace(task, content);
  const { value: standing } = useVisibleTaskTab(task, (ref) =>
    (ref.kind === "app-group" ? groupTabPlace(ref.group) : ref.kind === "app-changes" ? CHANGES_TAB : undefined) === content || undefined);
  return standing ? seq : undefined;
}

export function updateTabPlace(task: string, content: ChangesContent, patch: Partial<ChangeHistoryPlace>) {
  const key = openedKey(task, content, onlyThisTask(content));
  useTabPlaces.setState(({ filters, opened }) => {
    const { seq, ...narrowed } = changeHistoryPlace({ ...filters[content], seq: opened[key], ...patch });
    return { filters: { ...filters, [content]: narrowed }, opened: { ...opened, [key]: seq } };
  });
}
