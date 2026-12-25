import { create } from "zustand";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { onlyThisTask, useOnlyThisTask, type AppWideContent } from "@/features/inbox/OnlyThisTask";
import { changeHistoryHome, changeHistoryPlace, type ChangeHistoryPlace } from "./place";

/** What was searched and opened in a tab beside a task: another tab in between leaves it so. */
const useTabPlaces = create<Record<string, ChangeHistoryPlace>>(() => ({}));

export type ChangesContent = Exclude<AppWideContent, "automations">;
export const CHANGES_TAB = "changes";
export const groupTabPlace = (group: number) => `group-${group}` as const;

/** All changes stand the same beside every task; a task's alone are its own place, as another task has none of them. */
const placeKey = (task: string, content: ChangesContent, only: boolean) => only ? `${content} ${task}` : content;

export function useTabPlace(task: string, content: ChangesContent): ChangeHistoryPlace {
  const key = placeKey(task, content, useOnlyThisTask(content));
  return useTabPlaces((places) => places[key]) ?? changeHistoryHome;
}

/** The change open in the tab standing beside the task, whose row its card marks. */
export function useOpenedBeside(task: string, content: ChangesContent): number | undefined {
  const { seq } = useTabPlace(task, content);
  const { value: standing } = useVisibleTaskTab(task, (ref) =>
    (ref.kind === "app-group" ? groupTabPlace(ref.group) : ref.kind === "app-changes" ? CHANGES_TAB : undefined) === content || undefined);
  return standing ? seq : undefined;
}

export function updateTabPlace(task: string, content: ChangesContent, patch: Partial<ChangeHistoryPlace>) {
  const key = placeKey(task, content, onlyThisTask(content));
  useTabPlaces.setState((places) => ({ [key]: changeHistoryPlace({ ...places[key], ...patch }) }));
}
