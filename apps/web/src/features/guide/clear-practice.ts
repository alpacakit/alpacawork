import { z } from "zod";
import { create } from "zustand";
import { i18n } from "@alpacawork/i18n";
import { SAMPLE_PROJECT_NAME } from "@alpacawork/contract";
import { commandRoute } from "@alpacawork/contract/command-path";
import type { ProjectedIndexDTO } from "@alpacawork/contract/control";
import { isFinished } from "@alpacawork/contract/branch";
import { ApiError, retryOf } from "@/data/client";
import { rowWriteBasis, workspaceWriteBasis } from "@/data/connection";
import { sendDirectIntent } from "@/data/direct-write";
import { useProjects } from "@/data/queries";
import { queryClient } from "@/data/query-client";
import { serverReadFacts } from "@/data/read-model";
import { api, indexKey } from "@/data/resources";
import { intentKey } from "@/data/write-intent";
import { useConversation } from "@/features/coordinator/coordinator";
import { dropRequest } from "@/features/coordinator/editor/draft";
import { problemText } from "@/features/forms/problem-text";
import { deviceValue } from "@/lib/device-storage";
import { notify, recordFailure } from "@/lib/notify";
import { useViewStore } from "@/state/view-store";
import { showHome } from "./guide-definition";
import { guideStage, pauseGuide } from "./guide-state";
import { GUIDES } from "./guides";
import { isLeaving, leaves, practiceIn, usePracticeProject } from "./practice";

/**
 * Taking the practice project away: offered as a walkthrough in it ends or is put aside, and done by itself once the
 * person makes a project of their own without having used it. Archived, so it can be put back from the settings; the
 * next walkthrough makes a new one.
 */

/** The practice project where it can go: one the person put a project of their own in stays. */
const clearableIn = (projects: readonly { id: string; parentId: string | null }[], id: string | undefined) =>
  id !== undefined && !projects.some(each => each.parentId === id) ? id : undefined;
const index = () => queryClient.getQueryData<ProjectedIndexDTO>(indexKey);
const clearable = () => { const projects = index()?.projects ?? []; return clearableIn(projects, practiceIn(projects)); };
export const useClearablePractice = () => clearableIn(useProjects(), usePracticeProject());

/** The practice project the person chose to keep on this browser: that one is not asked about again. */
const kept = deviceValue<string>("alpacawork.practiceKept", { read: raw => raw, write: id => id }, "");
export const keepPractice = () => { const id = clearable(); if (id) kept.set(id); };

/** Whether the page asks if the practice project goes (ClearPractice). */
export const useClearAsk = create<{ open: boolean }>(() => ({ open: false }));
/** Asks once a walkthrough in it is over, unless it was kept before. */
export const askToClear = () => { const id = clearable(); if (id && id !== kept.get()) useClearAsk.setState({ open: true }); };

/** The one place its going is said in: under way, done, or failed. */
const NOTICE = "practice-project";
/** What the archive waits for: every Run below the project, whatever its Task's state. */
const unfinishedRuns = z.object({ runs: z.array(z.object({ id: z.string() })) });
const POLL_MS = 500, POLLS = 40;
const pause = () => new Promise(done => setTimeout(done, POLL_MS));

/** Stops what is still open in the project, waits for its Runs to end, and archives it. */
async function archive(id: string) {
  const root = useConversation.getState().root;
  const tasks = (serverReadFacts(queryClient)?.tasks ?? []).filter(each => each.projectId === id && each.kind === "task" && !isFinished(each.state));
  const open = new Set(tasks.map(each => each.id));
  // Stopping a Task stops those below it.
  for (const task of tasks.filter(each => !each.parentId || !open.has(each.parentId)))
    await sendDirectIntent(queryClient, intentKey(root, "task/report", task.id), { path: "task/report", response: "task", label: task.title },
      () => ({ task: task.id, state: "stopped", expectedTaskHash: task.hash }), rowWriteBasis(task.id, task.hash));
  for (let left = POLLS; left > 0; left--) {
    if (!(await api.request(`${commandRoute("run/list")}?${new URLSearchParams({ under: id })}`, unfinishedRuns)).runs.length) break;
    if (left === POLLS) notify.pending(i18n.t("tree:guide.clear.going"), { id: NOTICE });
    await pause();
  }
  const hash = serverReadFacts(queryClient)?.tasks.find(each => each.id === id)?.hash;
  if (!hash) throw new ApiError("The practice project is not listed", "conflict", "reread");
  const { task } = await sendDirectIntent(queryClient, intentKey(root, "practice/archive", id), { path: "task/archive", response: "task", label: SAMPLE_PROJECT_NAME },
    () => ({ task: id, expectedTaskHash: hash }), rowWriteBasis(id, hash));
  return task.hash;
}
/** Says it once, with the way to try again; a write whose result is not known is said, and checked, by its own notice. */
function failed(error: unknown, text: string, again: () => void) {
  recordFailure(error, "practice project");
  if (retryOf(error) === "check") { notify.dismiss(NOTICE); return; }
  notify.error(text, { id: NOTICE, detail: problemText(error), action: { label: i18n.t("translation:retry"), run: () => { notify.hide(NOTICE); again(); } } });
}
/** Walkthroughs left partway in it start over in the next one; that one was once read stays. Returns what takes that back. */
function startOver() {
  const begun = partway();
  for (const { stored, stage } of begun) stored.set({ stage: "done", ...stage.read && { read: true } });
  return () => { for (const { stored, stage } of begun) if (stored.get()?.stage === "done") stored.set(stage); };
}
/** The walkthroughs in it begun and not over, put aside ones included. */
const partway = () => GUIDES.flatMap(guide => {
  const stored = guideStage(guide), stage = stored.get();
  return guide.practice && stage && stage.stage !== "done" ? [{ stored, stage }] : [];
});

/** `why`: said with it where the person did not ask for it. */
async function take(id: string, why?: string) {
  const again = () => leaves(take(id, why));
  try {
    const hash = await archive(id), goOn = startOver();
    const restore = () => {
      sendDirectIntent(queryClient, intentKey(useConversation.getState().root, "practice/restore", id), { path: "task/restore", response: "task", label: SAMPLE_PROJECT_NAME },
        () => ({ task: id, expectedTaskHash: hash }), workspaceWriteBasis())
        .then(goOn, error => failed(error, i18n.t("tree:guide.clear.restoreFailed"), restore));
    };
    notify.success(i18n.t("tree:guide.clear.gone"), { id: NOTICE, detail: why,
      action: { label: i18n.t("tree:guide.reopen"), run: () => { notify.hide(NOTICE); restore(); } } });
    // The list lets it go a moment after.
    for (let left = POLLS; left > 0 && index()?.projects.some(each => each.id === id); left--) await pause();
  } catch (error) { failed(error, i18n.t("tree:guide.clear.failed"), again); }
}
/** The person's own press: the page leaves the project first, so nothing on it is read once it is gone. */
export function clearPractice() {
  const id = clearable();
  if (!id || isLeaving()) return;
  // Put aside until it is gone, so where that fails they go on from there.
  for (const guide of GUIDES) if (guide.practice) pauseGuide(guide);
  dropRequest();
  showHome();
  useViewStore.getState().setProject(null);
  leaves(take(id));
}
/**
 * Once the person has a project of their own (`made`, which may have the practice project's name): a practice project
 * nothing was ever asked for in, and no walkthrough is partway in, goes by itself.
 */
export function clearUnusedPractice(made: string) {
  const id = clearable();
  if (!id || id === made || isLeaving() || id === kept.get() || index()?.counts.tasks[id] || partway().length) return;
  leaves(take(id, i18n.t("tree:guide.clear.unused")));
}
