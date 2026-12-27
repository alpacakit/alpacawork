import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { GearButton } from "@/components/ui/gear-button";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Seg } from "@/components/ui/tabs";
import { usePolicies } from "@/data/policies";
import { useWorkspaceInfo } from "@/data/queries";
import type { Task } from "@/data/types";
import { ancestorsOf } from "@/domain/tasks";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { CardGuide } from "./CardGuide";
import { glanceOf } from "./glance";

type PolicyTask = Pick<Task, "id" | "kind" | "projectId">;
/** The key of the global policy among the choices, whose other keys are project IDs. */
const GLOBAL = "global";
/** The one the reader chose to see, kept from task to task where the task has it. */
const useChosen = create<{ key?: string }>(() => ({}));

/**
 * The policies a task's agents are given, in the order they are given: the global one, then each project's from the top
 * down to the task's own (a project's: itself). `text` is undefined until it is read. The one shown until the reader
 * chooses is the nearest that says something.
 */
function useCardPolicies(task: PolicyTask) {
  const id = task.kind === "project" ? task.id : task.projectId;
  const projects = useWorkspaceInfo((info) => info.projects);
  const { query, policyOf } = usePolicies(id);
  const chosen = useChosen((state) => state.key);
  const own = projects.find((project) => project.id === id);
  const policies = [null, ...(own ? [...ancestorsOf(projects, own).reverse(), own] : [])]
    .map((project) => ({ key: project?.id ?? GLOBAL, project, text: query.data && (policyOf(project?.id ?? null)?.text ?? "") }));
  const shown = policies.find(({ key }) => key === chosen) ?? policies.filter(({ text }) => text).at(-1) ?? policies.at(-1)!;
  return { query, policies, shown };
}

/** One of the policies at a glance, and the choice of which. */
export function PolicyCardBody({ task }: { task: PolicyTask }) {
  const { t } = useTranslation(["panels", "reader", "ui"]);
  const { query, policies, shown } = useCardPolicies(task);
  if (query.error && !query.data) return <ReadFailure what={t("settings.policy.loadError")} error={query.error} retry={() => void query.refetch()} />;
  return <div className="flex flex-col">
    {/* A project's name takes at most half the narrowest card, so two always share a line. */}
    <div data-card-choice className="on-words flex pb-2"><Seg track className="[&>button]:max-w-32" label={t("settings.tabs.policy")} value={shown.key} onChange={(key) => useChosen.setState({ key })}
      items={policies.map(({ key, project }) => [key, project ? project.alias?.trim() || project.title : t("reader:checkCatalog.scopeGlobal")])} /></div>
    {/* Two lines of room for each, so what is under the card stays where it is while the words fit them. */}
    {shown.text === undefined ? <div data-card-words className="h-[2lh] w-full overflow-hidden text-sm"><RegionSkeleton shape="text" rows={2} /></div>
      : shown.text ? <p dir="auto" data-policy-glance data-card-words className="line-clamp-2 min-h-[2lh] wrap-anywhere text-sm text-muted">{glanceOf(shown.text)}</p>
        : <CardGuide say={t(shown.project ? "ui:inbox.widgets.guide.policyProject" : "ui:inbox.widgets.guide.policyGlobal")} onSetUp={() => openPolicy(shown.project?.id)} />}
  </div>;
}

const openPolicy = (project: string | undefined) => project ? useDialogStore.getState().openProject(project, "policy") : openSettings("policy");

/** Opens where the policy the card shows is read whole and changed. */
export function useOpenShownPolicy(task: PolicyTask) {
  const { shown: { project } } = useCardPolicies(task);
  return () => openPolicy(project?.id);
}

/** Leads to where the policy shown is read whole and changed. */
export function PolicyCardGear({ task }: { task: PolicyTask }) {
  const { t } = useTranslation("changes");
  const open = useOpenShownPolicy(task);
  return <GearButton data-policy-settings label={t("detail.openPolicySettings")} onClick={open} />;
}
