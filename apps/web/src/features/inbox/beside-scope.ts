import { deviceValue, jsonCodec } from "@/lib/device-storage";

/** Whose of an app-wide content is shown beside a task: the task's and those below it, its project's, or every project's. */
export const BESIDE_SCOPES = ["task", "project", "all"] as const;
export type BesideScope = typeof BESIDE_SCOPES[number];
export type AppWideContent = "changes" | "automations" | `group-${number}`;
type ChosenScopes = Readonly<Partial<Record<AppWideContent, BesideScope>>>;

/** What was chosen on this device for each content: a card and the tab it opens go together, from task to task. */
export const chosenScopes = deviceValue<ChosenScopes>("alpacawork.inbox.besideScope", jsonCodec<ChosenScopes>((value) =>
  value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([, scope]) => BESIDE_SCOPES.includes(scope))) : null), {});

export const chooseBesideScope = (content: AppWideContent, scope: BesideScope) => chosenScopes.set({ ...chosenScopes.get(), [content]: scope });
export const requestedScope = (chosen: ChosenScopes, content: AppWideContent): BesideScope => chosen[content] ?? "task";

/** Whether the content is narrowed to what the open task or its project did, so that the next task's may be another list. */
export const followsTask = (content: AppWideContent) => requestedScope(chosenScopes.get(), content) !== "all";
