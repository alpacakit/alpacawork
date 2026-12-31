import { useTranslation } from "react-i18next";
import { Disclosure } from "@/components/ui/disclosure";
import { ReadFailure } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { usePolicies } from "@/data/policies";
import { useTask, useTaskView } from "@/data/queries";
import type { WorkspaceInfo } from "@/data/types";
import { ancestorsOf } from "@/domain/tasks";
import { draftSummary } from "./settings-draft";
import type { Project } from "./use-project-save";

/** How a policy differs from AGENTS.md. Shown, not behind a hover, so a phone gets it too. */
export function PolicyVersusAgentsMd() {
  const { t } = useTranslation("panels");
  // The detail is an element so it starts its own line under the title.
  return <Message data-policy-vs-agents-md tone="info" size="band" className="rounded-box" title={t("project.policyVsAgentsMd.title")}
    description={<>{t("project.policyVsAgentsMd.detail")}</>} />;
}

/**
 * What else this project's agents are given, folded: the global policy, then what each project above passes on, the
 * nearest last. `project` may name a parent it is not saved in yet, whose policies are then read for that parent.
 */
export function InheritedPolicies({ project, projects }: { project: Project; projects: WorkspaceInfo["projects"] }) {
  const { t } = useTranslation("panels");
  const saved = projects.find(({ id }) => id === project.id)?.parentId === project.parentId;
  const { policyOf } = usePolicies(saved ? project.id : project.parentId ?? project.id);
  const above = ancestorsOf(projects, project).reverse(), shared = policyOf(null)?.text ?? "";
  if (!above.length && !shared) return null;
  return <Disclosure className="mt-2 text-sm" data-project-inherited swap="" rowClassName="touch-target-y text-muted" summary={t("project.inherited")}>
    {shared && <div className="mt-2" data-project-inherited-from="global">
      <p className="m-0">{t("settings.policy.global")}</p>
      <InheritedPolicy text={shared} />
    </div>}
    {above.map((each) => <AncestorContext key={each.id} project={each} policy={policyOf(each.id)?.text ?? ""} />)}
  </Disclosure>;
}

/** What one project above passes on, as its agents are given it: its summary on one line, then its policy. */
function AncestorContext({ project, policy }: { project: Project; policy: string }) {
  const { t } = useTranslation("panels");
  const task = useTask(project.id);
  const { detail, query } = useTaskView(task);
  if (!detail) return query.isError ? <ReadFailure what={t("project.inheritedError", { title: project.title })} error={query.error} className="mt-2" retry={() => void query.refetch()} /> : <RegionSkeleton shape="text" />;
  const summary = draftSummary(detail.values.values);
  return <div className="mt-2" data-project-inherited-from={project.id}>
    <p className="m-0">{project.title}<span className="ml-2 text-soft tabular-nums">{project.id}</span></p>
    {summary.trim() && <p dir="auto" data-project-inherited-summary className="m-0 mt-1 text-muted [overflow-wrap:anywhere]">{summary}</p>}
    {policy && <InheritedPolicy text={policy} />}
  </div>;
}

const InheritedPolicy = ({ text }: { text: string }) =>
  <p dir="auto" className="m-0 mt-1 whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">{text}</p>;
