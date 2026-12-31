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
import { firstRunRead } from "@/data/first-run";
import { useProjects } from "@/data/queries";
import { queryClient } from "@/data/query-client";
import { serverReadFacts } from "@/data/read-model";
import { api, indexKey } from "@/data/resources";
import { intentKey, watchNewWriteConfirmation } from "@/data/write-intent";
import { useConversation } from "@/features/coordinator/coordinator";
import { dropRequest } from "@/features/coordinator/editor/draft";
import { problemText } from "@/features/forms/problem-text";
import { deviceValue } from "@/lib/device-storage";
import { notify, recordFailure } from "@/lib/notify";
import { useViewStore } from "@/state/view-store";
import { showHome } from "./guide-definition";
import { coordinatorIsBusy } from "./coordinator-turns";
import { partwayIn, pauseGuide } from "./guide-state";
import { GUIDES } from "./guides";
import { isLeaving, leaves, practiceIn, practised, usePracticeProject } from "./practice";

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

const archiveKey = (id: string) => intentKey(useConversation.getState().root, "practice/archive", id);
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
  await sendDirectIntent(queryClient, archiveKey(id), { path: "task/archive", response: "task", label: SAMPLE_PROJECT_NAME },
    () => ({ task: id, expectedTaskHash: hash }), rowWriteBasis(id, hash));
}
/** Says it once, with the way to try again; a write whose result is not known is said, and checked, by its own notice. */
function failed(error: unknown, text: string, again: () => void) {
  recordFailure(error, "practice project");
  if (retryOf(error) === "check") { notify.dismiss(NOTICE); return; }
  notify.error(text, { id: NOTICE, detail: problemText(error), action: { label: i18n.t("translation:retry"), run: () => { notify.hide(NOTICE); again(); } } });
}
const stands = z.object({ task: z.object({ hash: z.string() }) });
/** Puts it back as it is by then; a walkthrough left partway in it goes on in it. */
async function restore(id: string) {
  try {
    const { task } = await api.request(`${commandRoute("task/get")}?${new URLSearchParams({ task: id })}`, stands);
    await sendDirectIntent(queryClient, intentKey(useConversation.getState().root, "practice/restore", id), { path: "task/restore", response: "task", label: SAMPLE_PROJECT_NAME },
      () => ({ task: id, expectedTaskHash: task.hash }), workspaceWriteBasis());
  } catch (error) { failed(error, i18n.t("tree:guide.clear.restoreFailed"), () => { void restore(id); }); }
}

/** `why`: said with it where the person did not ask for it; put back then, it is one they keep. `again`: their way to try it once more. */
async function take(id: string, again: () => void, why?: string) {
  // Said once the server has it, also where that is known only after the person had it checked.
  const gone = watchNewWriteConfirmation(archiveKey(id), () => {
    gone.stop();
    notify.success(i18n.t("tree:guide.clear.gone"), { id: NOTICE, detail: why,
      action: { label: i18n.t("tree:guide.reopen"), run: () => { notify.hide(NOTICE); if (why) kept.set(id); void restore(id); } } });
  });
  practised.set(id);
  try {
    await archive(id);
    // The list lets it go a moment after.
    for (let left = POLLS; left > 0 && index()?.projects.some(each => each.id === id); left--) await pause();
  } catch (error) {
    if (retryOf(error) !== "check") gone.stop();
    failed(error, i18n.t("tree:guide.clear.failed"), again);
  }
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
  leaves(take(id, clearPractice));
}
/**
 * Once the person has a project of their own: the practice project the workspace came with goes by itself, where nothing
 * was ever asked for in it and no walkthrough is partway in it.
 */
export async function clearUnusedPractice() {
  const { root } = useConversation.getState();
  const came = await queryClient.fetchQuery(firstRunRead(root)).then(({ state }) => state?.project, error => { recordFailure(error, "practice project"); });
  const id = clearable();
  if (!id || id !== came || isLeaving() || id === kept.get() || index()?.counts.tasks[id] || partwayIn(id).length || coordinatorIsBusy()) return;
  leaves(take(id, () => { void clearUnusedPractice(); }, i18n.t("tree:guide.clear.unused")));
}
