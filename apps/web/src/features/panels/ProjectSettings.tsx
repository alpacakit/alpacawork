import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { FormProvider, useFormContext, useFormState, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { SettingList } from "@/components/settings/SettingList";
import { SettingPlaceholder } from "@/components/settings/SettingPlaceholder";
import { SettingRow } from "@/components/settings/SettingRow";
import { SettingSection } from "@/components/settings/SettingSection";
import { SettingsActions } from "@/components/settings/SettingsActions";
import { ChangeReasonField } from "@/components/settings/ChangeReasonField";
import { Button } from "@/components/ui/button";
import { DisclosureSummary } from "@/components/ui/caret";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { FieldHint } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { openItemChangeHistory } from "@/features/change-history/open";
import { Input } from "@/components/ui/input";
import { Message } from "@/components/ui/message";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { NativeSelect } from "@/components/ui/native-select";
import { DEFAULT_SCHEMA, MAX_PROJECT_ALIAS_LENGTH } from "@alpacawork/contract";
import { useFieldCatalog, useTaskSchema } from "@/data/fields";
import { useTask, useTaskView, useWorkspaceInfo } from "@/data/queries";
import type { WorkspaceInfo } from "@/data/types";
import { Textarea } from "@/components/ui/textarea";
import { ProjectArchiveSection } from "@/features/archive/ProjectArchiveSection";
import { approvalChoices } from "@/features/automations/approval-data";
import { FolderInput } from "@/features/forms/FolderInput";
import { ProjectColorField } from "@/features/forms/ProjectColorField";
import { SubmitButton } from "@/features/forms/server-form";
import { SettingsSaveError } from "./SettingsSaveError";
import { SchemaFields } from "./SchemaFields";
import { draftValues, projectPolicyChanged, type ProjectDraft } from "./settings-draft";
import { useSettingsDraft } from "./settings-leave";
import { useProjectSave, type Project } from "./use-project-save";

/**
 * The fields, in the order they are read: name, summary, colour, the project it is in (shown, not changed here), code location,
 * its values, the fields its Tasks use, and Archive project. The save row stays below the scrolling content.
 */
export function ProjectSettings({ project, projects, actions, onArchived }: {
  project: Project; projects: WorkspaceInfo["projects"]; actions: HTMLDivElement | null;
  onArchived: () => void;
}) {
  const { t } = useTranslation("panels");
  const { t: automationsT } = useTranslation("automations");
  const { form, base, task, query, tasksSchema, approvalQuery, pending, busy, unconfirmed, unproven, blocked, writeDisabled, reread, reason, setReason } = useProjectSave(project, { includeApproval: true });
  const { fields: views, query: catalog } = useFieldCatalog();
  const above = useTaskSchema(project.parentId);
  const { isDirty, isSubmitting, isSubmitSuccessful, errors } = useFormState({ control: form.control });
  const dirty = isDirty, saving = isSubmitting || busy;
  let status = "";
  if (isSubmitting) status = t("settings.personal.saving");
  // A refusal is the one thing said about a save that did not happen.
  else if (errors.root?.server) status = "";
  else if (!unconfirmed && dirty) status = t("settings.status.dirty");
  else if (!unconfirmed && !form.blocked) status = t("settings.status.saved");
  const discard = () => { form.reset(undefined, { keepErrors: form.blocked }); setReason(""); };
  useSettingsDraft({ dirty, busy: isSubmitting || pending, discard });
  const draft = useWatch({ control: form.control }) as ProjectDraft;
  const policyChanged = base !== null && projectPolicyChanged(base.draft, draft);
  const approvalChanged = base !== null && (draft.editApproval ?? "inherit") !== base.draft.editApproval;
  const showReason = policyChanged || approvalChanged;
  // The draft waits for all reads: any failing is said with a retry, never left as the skeleton.
  const failed = base === null ? [query, tasksSchema, approvalQuery].filter((read) => read.isError) : [];
  if (failed.length) return <ReadFailure what={t("settings.global.readError")} error={failed[0]!.error}
    retry={() => failed.forEach((read) => void read.refetch())} />;
  if (base === null || !task) return <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={6} /></SettingPlaceholder>;

  const parent = projects.find(({ id }) => id === project.parentId);
  const fields = draft.fields ?? [];
  const editApproval = draft.editApproval ?? "inherit";
  const approvalLabel = automationsT("approval.projectLabel");
  // A project at the top inherits the app's default fields; one inside another, what that project uses.
  const inheritedFields = project.parentId === null ? [...DEFAULT_SCHEMA] : above.data?.fields;
  const inheritedFrom = project.parentId !== null && above.data?.from ? projects.find(({ id }) => id === above.data!.from)?.title ?? above.data.from : null;
  const issues = errors.root?.server || unconfirmed;
  const fieldsHeading = { id: "project-fields", title: t("settings.tabs.fields"), note: t("project.fieldsNote") };
  return <FormProvider {...form}>
    <div className="py-1" data-project-settings>
      {/* The fields hold still while a save is under way: what it answers is the base the next save starts from. */}
      <fieldset disabled={saving} data-project-fields className="m-0 min-w-0 border-0 p-0">
      <SettingList>
        <ProjectNameRow />
        <ProjectAliasRow />
        <ProjectSummaryRow />
        <SettingRow id="project-color" label={t("project.color")} layout="stack">
          <ProjectColorField id="project-color" labelledBy="project-color-label" name={draft.title ?? project.title} value={draft.color}
            onChange={(color) => form.setValue("color", color, { shouldDirty: true })} />
        </SettingRow>
        <SettingRow id="project-parent-shown" label={t("project.parent")} layout="field">
          <span id="project-parent-shown" className="block text-muted [overflow-wrap:anywhere] [word-break:auto-phrase] @min-[32rem]/setting-list:text-end">
            {parent ? t("project.named", { title: parent.title, id: parent.id }) : t("forms:moveForm.top")}</span>
        </SettingRow>
        <ProjectLocationRow project={project} projects={projects} />
        <SettingRow id="project-automation-approval" label={approvalLabel} layout="field">
          <div data-project-automation-approval={editApproval} className="min-w-0">
            <NativeSelect id="project-automation-approval" variant="field" value={editApproval} className="w-full"
              onChange={(event) => form.setValue("editApproval", event.target.value as typeof editApproval, { shouldDirty: true })}>
              {approvalChoices(automationsT, approvalQuery.data?.editApproval.inherited ?? null, projects).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </NativeSelect>
          </div>
        </SettingRow>
      </SettingList>
      <div className="mt-8" />
      <ProjectPolicySection project={project} projects={projects} />
      {views ? <SchemaFields heading={fieldsHeading} fields={fields} own={draft.ownFields ?? false} views={views} inheritedFrom={inheritedFrom}
        inherited={inheritedFields}
        onChange={(next, own) => { form.setValue("fields", next, { shouldDirty: true }); form.setValue("ownFields", own, { shouldDirty: true }); }} />
        : <SettingSection {...fieldsHeading} spaced>
          {catalog.isError ? <ReadFailure what={t("fields.loadError")} error={catalog.error} retry={() => void catalog.refetch()} />
            : <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={4} /></SettingPlaceholder>}
        </SettingSection>}
      </fieldset>
      <ProjectArchiveSection project={{ id: project.id, title: task.title, hash: task.hash }} dirty={dirty} saving={saving}
        onArchived={onArchived} />
    </div>
    {actions && (dirty || saving || issues || isSubmitSuccessful) && createPortal(<div data-project-save>
      {showReason && <ChangeReasonField id="project-reason" className="mb-2" value={reason} onChange={setReason} disabled={saving} />}
      <SettingsActions status={status}
        issues={issues &&
          <SettingsSaveError form={form} reread={reread} unconfirmed={unconfirmed} unproven={unproven} disabled={isSubmitting || pending} />}>
        <Button variant="outline" disabled={!dirty || saving} onClick={discard}>{t("settings.discard")}</Button>
        <SubmitButton form={form} disabled={!dirty || writeDisabled || saving || blocked}
          label={t("settings.server.save")} onClick={() => void form.save()} />
      </SettingsActions>
    </div>, actions)}
  </FormProvider>;
}

/**
 * The project's name, as the settings and the setup's last step show it, in the form of `useProjectSave`. `stacked`: the
 * box under the name, full width, where the place is narrower than Settings.
 */
export function ProjectNameRow({ preview, stacked = false }: { preview?: string; stacked?: boolean }) {
  const { t } = useTranslation("panels");
  const { register, formState: { errors } } = useFormContext<ProjectDraft>();
  return <SettingRow id="project-name" label={t("project.name")} layout={stacked ? "stack" : "field"} error={errors.title?.message}>
    <Input key={preview === undefined ? "draft" : "preview"} id="project-name" dir="auto" autoComplete="off"
      aria-invalid={!!errors.title} {...(preview === undefined ? register("title") : { value: preview, readOnly: true })} />
  </SettingRow>;
}

/** Optional short display name used in narrow headers before falling back to the tile mark alone. */
function ProjectAliasRow() {
  const { t } = useTranslation("panels");
  const { register, formState: { errors } } = useFormContext<ProjectDraft>();
  return <SettingRow id="project-alias" layout="drop" label={t("project.alias")} hint={t("project.aliasHint", { max: MAX_PROJECT_ALIAS_LENGTH })} error={errors.alias?.message}>
    <Input id="project-alias" dir="auto" autoComplete="off" maxLength={MAX_PROJECT_ALIAS_LENGTH}
      placeholder={t("project.aliasPlaceholder")} aria-invalid={!!errors.alias} className="w-44 max-w-full min-w-0 @max-[32rem]/setting-list:w-full" {...register("alias")} />
  </SettingRow>;
}

/**
 * What the project is for, in one sentence: read beside its name to choose where a request goes. Not in setup or the
 * new project dialog: agents write it with the project's first request when it is empty.
 */
function ProjectSummaryRow() {
  const { t } = useTranslation("panels");
  const { register, formState: { errors } } = useFormContext<ProjectDraft>();
  return <SettingRow id="project-summary" label={t("project.summary")} hint={t("project.summaryHint")} error={errors.summary?.message}
    layout="stack">
    <Textarea id="project-summary" dir="auto" rows={2} aria-invalid={!!errors.summary} className="block min-h-[calc(2lh+--spacing(4)+2px)] w-full min-w-0 [field-sizing:content]"
      placeholder={t("project.summaryEmpty")} {...register("summary")} />
  </SettingRow>;
}

/** Where its agents start on this PC; empty, where the nearest project above names, else the workspace. */
export function ProjectLocationRow({ project, projects, rootHint, preview, stacked = false }: { project: Project; projects: WorkspaceInfo["projects"]; preview?: string; stacked?: boolean;
  /** Where it is read before the person has chosen a folder (setup), a hint for the folder it falls back to. */
  rootHint?: (path: string) => string }) {
  const { t } = useTranslation("panels");
  const root = useWorkspaceInfo((info) => info.root);
  const { control, setValue, formState: { errors } } = useFormContext<ProjectDraft>();
  const cwd = useWatch({ control, name: "cwd" });
  const inherited = inheritedLocation(projects, project);
  // The label stays by the field while the folder list below it is open.
  return <SettingRow id="project-location" label={t("project.cwd")} layout={stacked ? "stack" : "field"} className="items-start"
    hint={inherited ? t("project.locationInherits", { path: inherited }) : (rootHint?.(root) ?? t("project.locationRoot", { path: root }))} error={errors.cwd?.message}>
    <div className="min-w-0">
      <FolderInput id="project-location" value={preview ?? cwd} onChange={(value) => setValue("cwd", value, { shouldDirty: true })} />
    </div>
  </SettingRow>;
}

/** One free text: what to write is the person's own; the example only suggests what helps (how to work, what not to do). */
export function ProjectPolicySection({ project, projects, note, unread }: { project: Project; projects: WorkspaceInfo["projects"]; unread?: string;
  /** Where it is read before the project has any inside it (setup), a note that names only this project's agents. */
  note?: string }) {
  const { t } = useTranslation("panels");
  const { control, register } = useFormContext<ProjectDraft>();
  const policy = useWatch({ control, name: "policy" }) ?? "";
  return <SettingSection id="project-policy-heading" title={t("project.policy")} note={note ?? t("project.policyNote")} spaced>
    {/* Shown, not behind a hover, so a phone gets it too; the detail is an element so it starts its own line under the title. */}
    <Message data-policy-vs-agents-md tone="info" size="band" className="rounded-lg" title={t("project.policyVsAgentsMd.title")}
      description={<>{t("project.policyVsAgentsMd.detail")}</>} />
    <Textarea key={unread === undefined ? "draft" : "unread"} id="project-policy" dir="auto" aria-labelledby="project-policy-heading"
      aria-describedby={unread === undefined ? "project-policy-count" : undefined}
      placeholder={unread ?? t("project.policyExample")} className="min-h-56 whitespace-pre-wrap"
      {...(unread === undefined ? register("policy") : { value: "", readOnly: true })} />
    <div className="mt-0 flex items-center justify-between gap-2">
      {unread === undefined && (
        <Button type="button" variant="ref" data-project-policy-change-history className="gap-1.5 text-xs narrow:min-h-11"
          onClick={() => openItemChangeHistory({ kind: "project-policy", target: project.id, project: project.id })}>
          <Icon name="history" className="size-3.5" />
          <span>{t("changes:openItemHistory")}</span>
        </Button>
      )}
      <FieldHint id="project-policy-count" className="ms-auto mt-0 text-end tabular-nums" aria-hidden={unread !== undefined}>
        {unread === undefined ? t("project.policyCount", { count: [...policy].length }) : "\u00a0"}
      </FieldHint>
    </div>
    <InheritedLines project={project} projects={projects} />
  </SettingSection>;
}

/** The projects above this one, nearest first. */
function ancestorsOf(projects: WorkspaceInfo["projects"], project: Project): Project[] {
  const above: Project[] = [];
  for (let at = projects.find(({ id }) => id === project.parentId); at; at = projects.find(({ id }) => id === at!.parentId)) above.push(at);
  return above;
}

/** Where a project's agents start when it names no folder: the nearest project above it that does. */
function inheritedLocation(projects: WorkspaceInfo["projects"], project: Project): string | null {
  return locationAbove(projects, project.parentId);
}
/** The folder a project in `parent` (null: at the top) starts in when it names none: that project's, or the nearest above. */
export function locationAbove(projects: WorkspaceInfo["projects"], parent: string | null): string | null {
  for (let at = projects.find(({ id }) => id === parent); at; at = projects.find(({ id }) => id === at!.parentId)) if (at.cwd) return at.cwd;
  return null;
}

/** What the projects above this one pass on to its agents (each one's context, as the policy chain carries it), folded. */
function InheritedLines({ project, projects }: { project: Project; projects: WorkspaceInfo["projects"] }) {
  const { t } = useTranslation("panels");
  const [open, setOpen] = useState(false);
  const above = ancestorsOf(projects, project).reverse();
  // A project at the top is passed nothing.
  if (!above.length) return null;
  return <details className="mt-2 text-sm" open={open} onToggle={(event) => setOpen(event.currentTarget.open)} data-project-inherited>
    <DisclosureSummary className="justify-between gap-4 text-muted narrow:min-h-11">{t("project.inherited")}<DisclosureChevron open={open} /></DisclosureSummary>
    {open && above.map((each) => <AncestorContext key={each.id} project={each} />)}
  </details>;
}

/** What one project above passes on, as its agents are given it: its summary on one line, then its policy. */
function AncestorContext({ project }: { project: Project }) {
  const { t } = useTranslation("panels");
  const task = useTask(project.id);
  const { detail, query } = useTaskView(task);
  if (!detail) return query.isError ? <ReadFailure what={t("project.inheritedError", { title: project.title })} error={query.error} className="mt-2" retry={() => void query.refetch()} /> : <RegionSkeleton shape="text" />;
  const { summary, policy } = draftValues(detail.values.values);
  return <div className="mt-2" data-project-inherited-from={project.id}>
    <p className="m-0">{project.title}<span className="ml-2 text-soft tabular-nums">{project.id}</span></p>
    {summary.trim() && <p dir="auto" data-project-inherited-summary className="m-0 mt-1 text-muted [overflow-wrap:anywhere]">{summary}</p>}
    {policy.trim() && <p dir="auto" className="m-0 mt-1 whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">{policy}</p>}
  </div>;
}
