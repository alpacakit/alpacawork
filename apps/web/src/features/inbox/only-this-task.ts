import { create } from "zustand";

/** Which of the app-wide contents beside a task show that task's alone: a card and the tab it opens go together, from task to task. */
const useOnly = create<Record<string, boolean>>(() => ({}));

export type AppWideContent = "changes" | "automations" | `group-${number}`;

export const useOnlyThisTask = (content: AppWideContent) => useOnly((only) => !!only[content]);
export const onlyThisTask = (content: AppWideContent) => !!useOnly.getState()[content];
export const showOnlyThisTask = (content: AppWideContent, on: boolean) => useOnly.setState({ [content]: on });
