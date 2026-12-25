import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { GearButton } from "@/components/ui/gear-button";
import { ReadFailure } from "@/components/ui/loadable";
import { Seg } from "@/components/ui/tabs";
import { usePolicies } from "@/data/policies";
import type { Task } from "@/data/types";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { glanceOf } from "./glance";

/** The policies a task's agents are given: the one of its project (a project's own), and the global one. */
export type CardPolicies = { project?: string; global?: string };
type Scope = keyof CardPolicies;
type PolicyTask = Pick<Task, "id" | "kind" | "projectId">;

const projectOf = (task: PolicyTask) => task.kind === "project" ? task.id : task.projectId;

export function useCardPolicies(task: PolicyTask): { policies: CardPolicies; error: unknown } {
  const id = projectOf(task);
  const { query, policyOf } = usePolicies(id);
  const project = policyOf(id)?.text, global = policyOf(null)?.text;
  return { policies: useMemo(() => ({ project, global }), [project, global]), error: query.error };
}

/** The one the reader chose to see, from task to task. Until then the project's, or the global one where that is all there is. */
const useChosen = create<{ scope?: Scope }>(() => ({}));
const useShownScope = ({ project, global }: CardPolicies): Scope => {
  const chosen = useChosen((state) => state.scope);
  return chosen ?? (!project && global ? "global" : "project");
};

/** One of the policies at a glance, and the choice of which. */
export function PolicyCardBody({ policies, error }: { policies: CardPolicies; error: unknown }) {
  const { t } = useTranslation(["panels", "reader"]);
  const scope = useShownScope(policies), text = policies[scope];
  if (error && text === undefined) return <ReadFailure error={error} />;
  return <div className="flex flex-col items-start gap-1.5">
    <Seg track label={t("settings.tabs.policy")} value={scope} onChange={(next) => useChosen.setState({ scope: next })}
      items={[["global", t("reader:checkCatalog.scopeGlobal")], ["project", t("reader:checkCatalog.scopeProject")]]} />
    {/* Two lines of room for either, so what is under the card stays where it is. */}
    <p dir="auto" data-policy-glance className="m-0 line-clamp-2 min-h-[2lh] wrap-anywhere text-sm text-muted">{text ? glanceOf(text) : t("settings.policy.savedEmpty")}</p>
  </div>;
}

/** Leads to where the policy shown is read whole and changed. */
export function PolicyCardGear({ task, policies }: { task: PolicyTask; policies: CardPolicies }) {
  const { t } = useTranslation("changes");
  const scope = useShownScope(policies);
  return <GearButton data-policy-settings label={t("detail.openPolicySettings")}
    onClick={() => scope === "global" ? openSettings("policy") : useDialogStore.getState().openProject(projectOf(task), "policy")} />;
}
