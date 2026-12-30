import { SAMPLE_PROJECT_NAME, newProjectColor } from "@alpacawork/contract";
import type { ProjectedIndexDTO } from "@alpacawork/contract/control";
import { workspaceWriteBasis } from "@/data/connection";
import { admitDirectIntent } from "@/data/direct-write";
import { queryClient } from "@/data/query-client";
import { indexKey } from "@/data/resources";
import { intentKey } from "@/data/write-intent";
import { navigateWhen } from "@/features/forms/accept-write";
import { notify } from "@/lib/notify";
import { useProjects } from "@/data/queries";
import { admissionError } from "@/data/write-intent";
import { useConversation } from "@/features/coordinator/coordinator";
import { useViewStore } from "@/state/view-store";

const projects = () => queryClient.getQueryData<ProjectedIndexDTO>(indexKey)?.projects ?? [];
/** The project a new workspace comes with, where walkthroughs set and ask for things without touching the person's own. */
const practiceIn = (listed: readonly { id: string; title: string }[]) => listed.find(each => each.title === SAMPLE_PROJECT_NAME)?.id;
export const usePracticeProject = () => practiceIn(useProjects());

const show = (id: string) => useViewStore.getState().setProject(id);
/** Shows the practice project where there is one; whether there is. */
export function showPractice(): boolean {
  const there = practiceIn(projects());
  if (there) show(there);
  return !!there;
}

/**
 * Shows the practice project, `then` once it is in view; one cleared away since is made again, and it is said when that
 * could not be done.
 */
export function inPractice(then?: () => void) {
  if (showPractice()) { then?.(); return; }
  const failed = (error: unknown) => notify.failure(error, { about: "practice project", id: "practice-project" });
  const submission = admitDirectIntent(queryClient, intentKey(useConversation.getState().root, "project/new", null),
    { path: "task/new", response: "task", label: SAMPLE_PROJECT_NAME, outcomes: "all" },
    () => ({ kind: "project", parent: "none", title: SAMPLE_PROJECT_NAME, color: newProjectColor(projects().map(({ color }) => color)) }), workspaceWriteBasis());
  if (submission.kind === "rejected") { failed(admissionError(submission.reason)); return; }
  submission.result.then(({ task }) => navigateWhen(() => projects().some(each => each.id === task.id), () => { show(task.id); then?.(); }), failed);
}
