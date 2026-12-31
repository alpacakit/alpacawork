import { SAMPLE_PROJECT_NAME, newProjectColor } from "@alpacawork/contract";
import { workspaceWriteBasis } from "@/data/connection";
import { admitDirectIntent } from "@/data/direct-write";
import { queryClient } from "@/data/query-client";
import { intentKey } from "@/data/write-intent";
import { navigateWhen } from "@/features/forms/accept-write";
import { notify } from "@/lib/notify";
import { changeFirstRun } from "@/data/first-run";
import { currentPracticeId, currentProjects, usePracticeId, useProjects } from "@/data/queries";
import { admissionError } from "@/data/write-intent";
import { useConversation } from "@/features/coordinator/coordinator";
import { deviceValue, useDeviceValue } from "@/lib/device-storage";
import { useViewStore } from "@/state/view-store";

/**
 * The project where walkthroughs set and ask for things without touching the person's own: the one the server names
 * (FirstRun.project), the same on every screen and whatever its title, while it is still among the projects.
 */
export const practiceIn = (listed: readonly { id: string }[], named = currentPracticeId()) =>
  named !== null && listed.some(each => each.id === named) ? named : undefined;
export const usePracticeProject = () => practiceIn(useProjects(), usePracticeId());
/** The practice project this browser's progress through the walkthroughs is of. In any other they start over (show). */
const practised = deviceValue<string>("alpacawork.practice", { read: raw => raw, write: id => id }, "");
export const isPractised = (id: string) => practised.get() === id;
export const useIsPractised = (id: string | undefined) => useDeviceValue(practised) === id;
/** Whether the person has a project besides the practice one. */
export const useHasOwnProject = () => { const practice = usePracticeProject(); return useProjects().some(each => each.id !== practice); };

/** What was begun in another practice project starts over (guide-state.ts, which knows the walkthroughs). */
let startAfresh = () => {};
export const inAnotherPractice = (run: () => void) => { startAfresh = run; };
function show(id: string) {
  if (!isPractised(id)) { startAfresh(); practised.set(id); }
  useViewStore.getState().setProject(id);
}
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
  (making ??= make()).then(id => navigateWhen(() => practiceIn(currentProjects()) === id, () => { show(id); then?.(); }), failed);
}
/** Made but not named as the practice one yet, as that failed: trying again names it, also after a reload, and makes no second one. */
const unnamed = deviceValue<string>("alpacawork.practiceUnnamed", { read: raw => raw, write: id => id }, "");
/** It is being made until the list has it, whether or not the person waited to see it; not for ever where it never does. */
async function untilListed(id: string) {
  for (let left = 200; left > 0 && practiceIn(currentProjects()) !== id; left--) await new Promise(done => setTimeout(done, 100));
  making = null;
}
async function make(): Promise<string> {
  const { root } = useConversation.getState();
  const id = currentProjects().find(each => each.id === unnamed.get())?.id ?? await create(root);
  unnamed.set(id);
  await changeFirstRun(queryClient, root, { kind: "practice", project: id });
  unnamed.remove();
  void untilListed(id);
  return id;
}
async function create(root: string): Promise<string> {
  const submission = admitDirectIntent(queryClient, intentKey(root, "project/new", null),
    { path: "task/new", response: "task", label: SAMPLE_PROJECT_NAME, outcomes: "all" },
    () => ({ kind: "project", parent: "none", title: SAMPLE_PROJECT_NAME, color: newProjectColor(currentProjects().map(({ color }) => color)) }), workspaceWriteBasis());
  if (submission.kind === "rejected") throw admissionError(submission.reason);
  return (await submission.result).task.id;
}
