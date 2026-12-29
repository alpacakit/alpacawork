import { SAMPLE_PROJECT_NAME, newProjectColor } from "@alpacawork/contract";
import type { ProjectedIndexDTO } from "@alpacawork/contract/control";
import { workspaceWriteBasis } from "@/data/connection";
import { admitDirectIntent } from "@/data/direct-write";
import { queryClient } from "@/data/query-client";
import { indexKey } from "@/data/resources";
import { intentKey } from "@/data/write-intent";
import { navigateWhen } from "@/features/forms/accept-write";
import { notify } from "@/lib/notify";
import { useConversation } from "@/features/coordinator/coordinator";
import { useViewStore } from "@/state/view-store";

const projects = () => queryClient.getQueryData<ProjectedIndexDTO>(indexKey)?.projects ?? [];
/** The project a new workspace comes with, where walkthroughs set and ask for things without touching the person's own. */
const practice = () => projects().find(each => each.title === SAMPLE_PROJECT_NAME)?.id;

/** Shows the practice project; one cleared away since is made again. */
export function inPractice() {
  const show = (id: string) => useViewStore.getState().setProject(id);
  const there = practice();
  if (there) { show(there); return; }
  const submission = admitDirectIntent(queryClient, intentKey(useConversation.getState().root, "project/new", null),
    { path: "task/new", response: "task", label: SAMPLE_PROJECT_NAME, outcomes: "all" },
    () => ({ kind: "project", parent: "none", title: SAMPLE_PROJECT_NAME, color: newProjectColor(projects().map(({ color }) => color)) }), workspaceWriteBasis());
  if (submission.kind === "rejected") return;
  submission.result.then(({ task }) => navigateWhen(() => projects().some(each => each.id === task.id), () => show(task.id)),
    error => notify.failure(error, { about: "practice project", id: "practice-project" }));
}
