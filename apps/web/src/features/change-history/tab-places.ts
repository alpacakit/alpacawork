import { create } from "zustand";
import { changeHistoryHome, changeHistoryPlace, type ChangeHistoryPlace } from "./place";

/** What was searched and unfolded in a tab beside a task: another tab in between leaves it so. */
const useTabPlaces = create<Record<string, ChangeHistoryPlace>>(() => ({}));

/** A group stands the same beside every task. */
export const groupTabPlace = (group: number) => `group-${group}`;

export const useTabPlace = (key: string): ChangeHistoryPlace => useTabPlaces((places) => places[key]) ?? changeHistoryHome;

export const updateTabPlace = (key: string, patch: Partial<ChangeHistoryPlace>) =>
  useTabPlaces.setState((places) => ({ [key]: changeHistoryPlace({ ...places[key], ...patch }) }));
