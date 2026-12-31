import { z } from "zod";
import { create } from "zustand";
import { i18n } from "@alpacawork/i18n";
import { SAMPLE_PROJECT_NAME } from "@alpacawork/contract";
import { commandRoute } from "@alpacawork/contract/command-path";
import type { ProjectedIndexDTO } from "@alpacawork/contract/control";
import { isFinished } from "@alpacawork/contract/branch";
import { ApiError } from "@/data/client";
import { rowWriteBasis, workspaceWriteBasis } from "@/data/connection";
import { sendDirectIntent } from "@/data/direct-write";
import { useProjects } from "@/data/queries";
import { queryClient } from "@/data/query-client";
import { serverReadFacts } from "@/data/read-model";
import { api, indexKey } from "@/data/resources";
import { intentKey } from "@/data/write-intent";
import { useConversation } from "@/features/coordinator/coordinator";
import { dropRequest } from "@/features/coordinator/editor/draft";
import { deviceValue } from "@/lib/device-storage";
import { notify } from "@/lib/notify";
import { useViewStore } from "@/state/view-store";
import { showHome } from "./guide-definition";
import { going, guideStage } from "./guide-state";
import { GUIDES } from "./guides";
import { isLeaving, leaves, practiceIn } from "./practice";

/**
 * Taking the practice project away: offered as a walkthrough in it ends or is put aside, and done by itself once the
 * person makes a project of their own without having used it. Archived, so it can be put back from the settings; the
 * next walkthrough makes a new one.
 */

/** The practice project where it can go: one the person put a project of their own in stays. */
const clearableIn = (projects: readonly { id: string; title: string; parentId: string | null }[]) => {
  const id = practiceIn(projects);
  return id !== undefined && !projects.some(each => each.parentId === id) ? id : undefined;
};
const index = () => queryClient.getQueryData<ProjectedIndexDTO>(indexKey);
const clearable = () => clearableIn(index()?.projects ?? []);
export const useClearablePractice = () => clearableIn(useProjects());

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
function restore(id: string, hash: string) {
  sendDirectIntent(queryClient, intentKey(useConversation.getState().root, "practice/restore", id), { path: "task/restore", response: "task", label: SAMPLE_PROJECT_NAME },
    () => ({ task: id, expectedTaskHash: hash }), workspaceWriteBasis()).catch(failed);
}
const failed = (error: unknown) => { notify.failure(error, { about: "practice project", id: NOTICE }); };

async function take(id: string) {
  // Walkthroughs left partway in it start over in the next one; that one was once read stays.
  for (const guide of GUIDES) if (guide.practice) {
    const stored = guideStage(guide), stage = stored.get();
    if (stage && stage.stage !== "done") stored.set({ stage: "done", ...stage.read && { read: true } });
  }
  dropRequest();
  try {
    const hash = await archive(id);
    notify.success(i18n.t("tree:guide.clear.gone"), { id: NOTICE,
      action: { label: i18n.t("tree:guide.reopen"), run: () => { notify.hide(NOTICE); restore(id, hash); } } });
    // The list lets it go a moment after.
    for (let left = POLLS; left > 0 && index()?.projects.some(each => each.id === id); left--) await pause();
  } catch (error) { failed(error); }
}
/** The person's own press: the page leaves the project first, so nothing on it is read once it is gone. */
export function clearPractice() {
  const id = clearable();
  if (!id || isLeaving()) return;
  showHome();
  useViewStore.getState().setProject(null);
  leaves(take(id));
}
/** Once the person has a project of their own: a practice project nothing was ever asked for in goes by itself. */
export function clearUnusedPractice() {
  const id = clearable();
  if (!id || isLeaving() || id === kept.get() || index()?.counts.tasks[id] || GUIDES.some(guide => guide.practice && going(guideStage(guide).get()))) return;
  leaves(take(id));
}
