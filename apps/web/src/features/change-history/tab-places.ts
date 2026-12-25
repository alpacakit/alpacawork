import { create } from "zustand";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { changeHistoryHome, changeHistoryPlace, type ChangeHistoryPlace } from "./place";

/** What was searched and opened in a tab beside a task: another tab in between leaves it so. */
const useTabPlaces = create<Record<string, ChangeHistoryPlace>>(() => ({}));

export const CHANGES_TAB = "changes";
/** A group stands the same beside every task. */
export const groupTabPlace = (group: number) => `group-${group}` as const;

export const useTabPlace = (key: string): ChangeHistoryPlace => useTabPlaces((places) => places[key]) ?? changeHistoryHome;

/** The change open in the tab standing beside the task, whose row its card marks. */
export function useOpenedBeside(task: string, key: string): number | undefined {
  const { seq } = useTabPlace(key);
  const { value: standing } = useVisibleTaskTab(task, (ref) =>
    (ref.kind === "app-group" ? groupTabPlace(ref.group) : ref.kind === "app-changes" ? CHANGES_TAB : undefined) === key || undefined);
  return standing ? seq : undefined;
}

export const updateTabPlace = (key: string, patch: Partial<ChangeHistoryPlace>) =>
  useTabPlaces.setState((places) => ({ [key]: changeHistoryPlace({ ...places[key], ...patch }) }));
