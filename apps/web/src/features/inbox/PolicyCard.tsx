import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { GearButton } from "@/components/ui/gear-button";
import { ReadFailure } from "@/components/ui/loadable";
import { Seg } from "@/components/ui/tabs";
import { usePolicies } from "@/data/policies";
import { useWorkspaceInfo } from "@/data/queries";
import type { Task } from "@/data/types";
import { ancestorsOf } from "@/domain/tasks";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { glanceOf } from "./glance";

/** A policy a task's agents are given: the global one (no `project`) or a project's. */
export type CardPolicy = { project: { id: string; title: string; alias?: string | null } | null; text: string };
/** The key of the global policy among the choices, whose other keys are project IDs. */
const GLOBAL = "global";
const keyOf = ({ project }: CardPolicy) => project?.id ?? GLOBAL;

/** The policies a task's agents are given, in the order they are given: the global one, then each project's from the top down to the task's own (a project's: itself). */
export function useCardPolicies(task: Pick<Task, "id" | "kind" | "projectId">): { policies: readonly CardPolicy[]; error: unknown } {
  const id = task.kind === "project" ? task.id : task.projectId;
  const projects = useWorkspaceInfo((info) => info.projects);
  const { query: { data, error } } = usePolicies(id);
  const policies = useMemo(() => {
    const own = projects.find((project) => project.id === id);
    const textOf = (project: string | null) => data?.policies.find((each) => each.project === project)?.text ?? "";
    return [null, ...(own ? [...ancestorsOf(projects, own).reverse(), own] : [])].map((project) => ({ project, text: textOf(project?.id ?? null) }));
  }, [projects, data, id]);
  return { policies, error };
}

/** The one the reader chose to see, kept from task to task where the task has it. */
const useChosen = create<{ key?: string }>(() => ({}));
/** Until the reader chooses, the nearest policy that says something. */
function useShownPolicy(policies: readonly CardPolicy[]): CardPolicy | undefined {
  const chosen = useChosen((state) => state.key);
  return policies.find((each) => keyOf(each) === chosen) ?? policies.filter(({ text }) => text).at(-1) ?? policies.at(-1);
}

/** One of the policies at a glance, and the choice of which. */
export function PolicyCardBody({ policies, error }: { policies: readonly CardPolicy[]; error: unknown }) {
  const { t } = useTranslation(["panels", "reader"]);
  const shown = useShownPolicy(policies);
  if (error && !shown?.text) return <ReadFailure error={error} />;
  if (!shown) return null;
  return <div className="flex flex-col items-start gap-1.5">
    {/* A project's name takes at most half the narrowest card, so two always share a line. */}
    <Seg track className="[&>button]:max-w-32" label={t("settings.tabs.policy")} value={keyOf(shown)} onChange={(key) => useChosen.setState({ key })}
      items={policies.map((each) => [keyOf(each), (each.project && (each.project.alias?.trim() || each.project.title)) ?? t("reader:checkCatalog.scopeGlobal")])} />
    {/* Two lines of room for each, so what is under the card stays where it is. */}
    <p dir="auto" data-policy-glance className="m-0 line-clamp-2 min-h-[2lh] wrap-anywhere text-sm text-muted">{shown.text ? glanceOf(shown.text) : t("settings.policy.savedEmpty")}</p>
  </div>;
}

/** Leads to where the policy shown is read whole and changed. */
export function PolicyCardGear({ policies }: { policies: readonly CardPolicy[] }) {
  const { t } = useTranslation("changes");
  const project = useShownPolicy(policies)?.project;
  return <GearButton data-policy-settings label={t("detail.openPolicySettings")}
    onClick={() => project ? useDialogStore.getState().openProject(project.id, "policy") : openSettings("policy")} />;
}
