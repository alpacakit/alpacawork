import { create } from "zustand";
import { useViewStore } from "@/state/view-store";

/** Whose of an app-wide content is shown beside a task: the task's and those below it, its project's, or every project's. */
export const BESIDE_SCOPES = ["task", "project", "all"] as const;
export type BesideScope = typeof BESIDE_SCOPES[number];
export type AppWideContent = "changes" | "automations" | `group-${number}`;

/** What was chosen for each content: a card and the tab it opens go together, from task to task. */
export const useChosenScope = create<Record<string, BesideScope | undefined>>(() => ({}));

export const chooseBesideScope = (content: AppWideContent, scope: BesideScope | undefined) => useChosenScope.setState({ [content]: scope });
export const requestedScope = (chosen: BesideScope | undefined, project: string | null): BesideScope =>
  chosen ?? (project ? "project" : "all");

/** Whether the content was narrowed to what the open task or its project did, so that the next task's may be another list. */
export const followsTask = (content: AppWideContent) => requestedScope(useChosenScope.getState()[content], useViewStore.getState().project) !== "all";
