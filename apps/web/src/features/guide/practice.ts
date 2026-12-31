import { SAMPLE_PROJECT_NAME, newProjectColor } from "@alpacawork/contract";
import { workspaceWriteBasis } from "@/data/connection";
import { admitDirectIntent } from "@/data/direct-write";
import { queryClient } from "@/data/query-client";
import { intentKey } from "@/data/write-intent";
import { navigateWhen } from "@/features/forms/accept-write";
import { notify } from "@/lib/notify";
import { currentProjects, useProjects } from "@/data/queries";
import { admissionError } from "@/data/write-intent";
import { useConversation } from "@/features/coordinator/coordinator";
import { deviceValue, useDeviceValue } from "@/lib/device-storage";
import { useViewStore } from "@/state/view-store";

/**
 * The practice project this browser knows: the one walkthroughs last went on in, or that was last taken away. Their
 * progress is of that one (startAfresh).
 */
export const practised = deviceValue<string>("alpacawork.practice", { read: raw => raw, write: id => id }, "");
/**
 * The project a new workspace comes with, where walkthroughs set and ask for things without touching the person's own.
 * It goes by its name only until this browser knows one: one the person gave that name later is their own.
 */
export const practiceIn = (listed: readonly { id: string; title: string }[], known = practised.get()) =>
  listed.find(each => known ? each.id === known : each.title === SAMPLE_PROJECT_NAME)?.id;
export const usePracticeProject = () => practiceIn(useProjects(), useDeviceValue(practised));
/** Whether the person has a project besides the practice one. */
export const useHasOwnProject = () => { const practice = usePracticeProject(); return useProjects().some(each => each.id !== practice); };

const show = (id: string) => { practised.set(id); useViewStore.getState().setProject(id); };
/** Shows the practice project where there is one; whether there is. */
function showPractice(): boolean {
  const there = practiceIn(currentProjects());
  if (there) show(there);
  return !!there;
}

/** The practice project on its way out (clear-practice.ts): until it is gone it is not gone back to. */
let leaving: Promise<void> | null = null;
export const isLeaving = () => leaving !== null;
export const leaves = (gone: Promise<void>) => { leaving = gone.finally(() => { leaving = null; }); };

/** What was begun in a practice project that is gone starts over in the next one (guide-state.ts, which knows the walkthroughs). */
let startAfresh = () => {};
export const whenPracticeIsGone = (run: () => void) => { startAfresh = run; };

/** The practice project being made, for every press until it is there. */
let making: Promise<string> | null = null;
/**
 * Shows the practice project, `then` once it is in view; one cleared away since is made again, and it is said when that
 * could not be done.
 */
export function inPractice(then?: () => void) {
  if (leaving) { void leaving.then(() => inPractice(then)); return; }
  if (showPractice()) { then?.(); return; }
  const failed = (error: unknown) => { making = null; notify.failure(error, { about: "practice project", id: "practice-project" }); };
  (making ??= make()).then(id => navigateWhen(() => currentProjects().some(each => each.id === id), () => { making = null; show(id); then?.(); }), failed);
}
async function make(): Promise<string> {
  const submission = admitDirectIntent(queryClient, intentKey(useConversation.getState().root, "project/new", null),
    { path: "task/new", response: "task", label: SAMPLE_PROJECT_NAME, outcomes: "all" },
    () => ({ kind: "project", parent: "none", title: SAMPLE_PROJECT_NAME, color: newProjectColor(currentProjects().map(({ color }) => color)) }), workspaceWriteBasis());
  if (submission.kind === "rejected") throw admissionError(submission.reason);
  const { task } = await submission.result;
  startAfresh();
  return task.id;
}
