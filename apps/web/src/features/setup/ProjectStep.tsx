import { useState } from "react";
import { FormProvider, useFormState, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { ChangeReasonField } from "@/components/settings/ChangeReasonField";
import { Message } from "@/components/ui/message";
import { ReadFailure, ReadNote } from "@/components/ui/loadable";
import { policyChanged as isPolicyChanged } from "@/data/policies";
import { useWorkspaceInfo } from "@/data/queries";
import type { WorkspaceInfo } from "@/data/types";
import { problemText } from "@/features/forms/problem-text";
import { ProjectLocationRow, ProjectNameRow, ProjectPolicySection } from "@/features/panels/ProjectSettings";
import { useShowPolicyProblem } from "@/features/panels/PolicyEditor";
import { SettingsSaveError } from "@/features/panels/SettingsSaveError";
import { useProjectSave, type Project } from "@/features/panels/use-project-save";
import { FailureLine, StepButtons } from "./parts";

/**
 * Step 4: the project setup made, with the rows its settings have for its name, its code location and its policy (the
 * rest stays in Settings). Finish saves what changed, records setup as finished and opens the page on the project.
 */
export function ProjectStep({ projectId, onBack, onFinish }: { projectId: string; onBack?: () => void; onFinish: () => Promise<void> }) {
  const { t } = useTranslation("setup");
  const projects = useWorkspaceInfo(info => info.projects);
  const project = projects.find(each => each.id === projectId);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const finish = async (save?: () => Promise<boolean>) => {
    if (busy) return;
    setBusy(true); setFailure(null);
    try {
      if (save && !await save()) return;
      await onFinish();
    } catch (error) { setFailure(error); }
    finally { setBusy(false); }
  };
  const failed = failure ? <FailureLine text={t("project.failed")} detail={problemText(failure)} /> : null;
  // Archived or removed since setup made it: there is nothing to set here, and setup can still be finished.
  if (!project) return <div data-setup-panel="project">
    <Message tone="info" size="line" title={t("project.gone")} />
    <StepButtons back={onBack && { onClick: onBack, disabled: busy }} failure={failed}>
      <Button data-setup-finish className="min-h-11 px-6 narrow:w-full" disabled={busy} onClick={() => void finish()}>{t("project.finish")}</Button>
    </StepButtons>
  </div>;
  return <ProjectForm project={project} projects={projects} busy={busy} failed={failed} onBack={onBack} onFinish={finish} />;
}

function ProjectForm({ project, projects, busy, failed, onBack, onFinish }: {
  project: Project; projects: WorkspaceInfo["projects"]; busy: boolean; failed: React.ReactNode;
  onBack?: () => void; onFinish: (save?: () => Promise<boolean>) => Promise<void>;
}) {
  const { t } = useTranslation("setup");
  const { form, base, query, tasksSchema, policiesQuery, busy: saving, unconfirmed, unproven, blocked, writeDisabled, reread, reason, setReason, policyProblem, setPolicyProblem } = useProjectSave(project);
  useShowPolicyProblem("project-policy", policyProblem);
  const { isDirty, isSubmitting } = useFormState({ control: form.control });
  const title = useWatch({ control: form.control, name: "title" }) ?? "";
  const policy = useWatch({ control: form.control, name: "policy" }) ?? "";
  const hasDraft = base !== null;
  const policyChanged = base !== null && isPolicyChanged(base.draft.policy, policy);
  const failedReads = hasDraft ? [] : [query, tasksSchema, policiesQuery].filter(read => read.isError);
  const loading = !hasDraft && failedReads.length === 0;
  const loadingText = t("loading", { ns: "ui" });
  const working = busy || saving || isSubmitting;
  return <FormProvider {...form}>
    <div data-setup-panel="project">
      <span role="status" className="sr-only">{loading && loadingText}</span>
      {/* Settings' own rows, each stacked (its name, its hint, then the control): the panel is narrower than Settings. */}
      <fieldset disabled={!hasDraft || working} className="m-0 min-w-0 border-0 p-0">
        {/* Like the other steps' lists, the first row has no room above it: the step's heading keeps that. */}
        <div className="row-lines [&>:first-child]:pt-0">
          <ProjectNameRow stacked preview={hasDraft ? undefined : project.title} />
          <ProjectLocationRow stacked project={project} projects={projects} preview={hasDraft ? undefined : project.cwd ?? ""}
            rootHint={path => t("project.cwdHint", { path })} />
        </div>
        <div className="mt-8" />
        <ProjectPolicySection short project={project} projects={projects} note={t("project.policyNote")}
          problem={policyProblem} onProblemSettled={() => setPolicyProblem(null)}
          unread={hasDraft ? undefined : loading ? loadingText : "—"} />
      </fieldset>
      {policyChanged && <ChangeReasonField id="setup-project-reason" className="mt-4"
        value={reason} onChange={setReason} disabled={!hasDraft || working} />}
      {hasDraft && <SettingsSaveError form={form} reread={reread} rereadLabel={t("project.reread")} unconfirmed={unconfirmed} unproven={unproven} />}
      <StepButtons back={onBack && { onClick: onBack, disabled: working }}
        failure={failedReads.length > 0 ? <ReadFailure className="mb-3" what={t("project.title")} error={failedReads[0]!.error}
          disabled={failedReads.some(read => read.isFetching)} retry={() => failedReads.forEach(read => void read.refetch())} />
          : writeDisabled ? <ReadNote kind="absent" className="mb-3">{t("project.offline")}</ReadNote> : failed}>
        <Button data-setup-finish className="min-h-11 px-6 narrow:w-full" disabled={!hasDraft || working || !title.trim() || blocked || writeDisabled}
          onClick={() => void onFinish(isDirty ? form.save : undefined)}>{t("project.finish")}</Button>
      </StepButtons>
    </div>
  </FormProvider>;
}
