import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { FormProvider, useFormContext, useFormState, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { SettingList } from "@/components/settings/SettingList";
import { SettingFailure } from "@/components/settings/SettingReadFailure";
import { SettingPlaceholder } from "@/components/settings/SettingPlaceholder";
import { SettingRow } from "@/components/settings/SettingRow";
import { SettingSection } from "@/components/settings/SettingSection";
import { SettingsActions, useDraftStatus } from "@/components/settings/SettingsActions";
import { ChangeReasonField } from "@/components/settings/ChangeReasonField";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useSteadySend } from "@/data/send-wait";
import { notify } from "@/lib/notify";
import { DEFAULT_SCHEMA, MAX_PROJECT_ALIAS_LENGTH, SCOPED_SETTING_KEYS, type ResolvedScopedSettings } from "@alpacawork/contract";
import { useFieldCatalog, useTaskSchema } from "@/data/fields";
import { policyChanged as isPolicyChanged, type PolicyNotSaved } from "@/data/policies";
import { useWorkspaceInfo } from "@/data/queries";
import { useScopedSettings } from "@/data/scoped-settings";
import type { WorkspaceInfo } from "@/data/types";
import { Textarea } from "@/components/ui/textarea";
import { projectWithin } from "@/domain/tasks";
import { ProjectArchiveSection } from "@/features/archive/ProjectArchiveSection";
import { FolderInput } from "@/features/forms/FolderInput";
import { ProjectColorField } from "@/features/forms/ProjectColorField";
import { SubmitButton } from "@/features/forms/server-form";
import { ContextHelp } from "@/features/reader/ContextHelp";
import { SettingsSaveError } from "./SettingsSaveError";
import { SchemaFields } from "./SchemaFields";
import { TabsContent } from "@/components/ui/tabs";
import type { ProjectDialogTarget, ProjectTab } from "@/state/dialog-store";
import { ParentProjectSelect, TOP, parentGone } from "./ProjectOptions";
import { InheritedPolicies, PolicyVersusAgentsMd } from "./PolicyContext";
import { PolicyRow } from "./PolicyRow";
import { PolicyEditor, useShowPolicyProblem } from "./PolicyEditor";
import { ProjectBehaviorRows, ProjectNotificationRows, scopedFieldId, useScopedSettingName } from "./ScopedSettings";
import { unreadableLimits, type ProjectDraft } from "./settings-draft";
import { useSettingsDraft } from "./settings-leave";
import { useProjectSave, type Project } from "./use-project-save";

/** The tabs this draft spans: a move among them keeps it, and one save writes them all. */
const PROJECT_DRAFT_TABS = ["basic", "notifications", "behavior"] as const satisfies readonly ProjectTab[];
const APPROVAL = "automations.edit_approval";

/**
 * A project's settings but its models, as one draft over three tabs. Basic, in the order it is read: name, summary,
 * colour, the project it is in, code location, its values, the fields its Tasks use, and
 * Archive project. Notifications and Behavior: what the project decides in place of the workspace's settings. The save
 * row stays below the scrolling content and names a value that keeps the draft from being saved, whichever tab holds it.
 */
export function ProjectSettings({ project, projects, actions, tab, onTab, focus, onArchived }: {
  project: Project; projects: WorkspaceInfo["projects"]; actions: HTMLDivElement | null;
  tab: ProjectTab; onTab: (tab: ProjectTab) => void;
  focus?: ProjectDialogTarget["focus"];
  onArchived: () => void;
}) {
  const { t } = useTranslation("panels");
  const settingName = useScopedSettingName();
  const { checkKey, form, base, task, query, tasksSchema, scopedQuery, policiesQuery, pending, busy, unconfirmed, unproven, blocked, writeDisabled, reread, reason, setReason, policyProblem, setPolicyProblem } = useProjectSave(project, { scoped: true, onSaved: () => void notify.success(t("project.saved")) });
  const { fields: views, query: catalog } = useFieldCatalog();
  const { isDirty, isSubmitting, submitCount, errors } = useFormState({ control: form.control });
  const dirty = isDirty, saving = isSubmitting || busy;
  const draftStatus = useDraftStatus();
  const discard = () => { form.reset(undefined, { keepErrors: form.blocked }); setReason(""); setPolicyProblem(null); };
  useSettingsDraft({ dirty, busy: isSubmitting || pending, tabs: PROJECT_DRAFT_TABS, discard });
  const draft = useWatch({ control: form.control }) as ProjectDraft;
  const parents = projects.filter(({ id }) => !projectWithin(id, project.id, projects));
  const chosen = draft.parent ?? project.parentId ?? TOP, gone = chosen !== (project.parentId ?? TOP) && parentGone(chosen, parents);
  const parentError = gone ? t("translation:validation.parent_unavailable") : errors.parent?.message;
  // What it inherits is shown as the parent chosen passes it on, before the move is saved; one gone passes on nothing.
  const parentId = gone ? project.parentId : chosen === TOP ? null : chosen;
  const moving = parentId !== project.parentId, placed = moving ? { ...project, parentId } : project;
  const above = useTaskSchema(parentId), scopedAbove = useScopedSettings(parentId, moving);
  const steady = useSteadySend(writeDisabled, () => draft);
  const policyChanged = base !== null && isPolicyChanged(base.draft.policy, draft.policy ?? "");
  const approvalChanged = base !== null && draft.scoped !== undefined && draft.scoped[APPROVAL] !== base.draft.scoped[APPROVAL];
  const showReason = policyChanged || approvalChanged;
  // A save refused for a field of Basic shows that field, whichever tab the save was pressed on.
  const basicRefused = !!(errors.title || errors.alias || errors.summary || errors.parent || errors.cwd);
  useEffect(() => { if (submitCount && basicRefused) onTab("basic"); }, [submitCount]);
  useEffect(() => { if (policyProblem) onTab("basic"); }, [policyProblem]);
  useShowPolicyProblem("project-policy", policyProblem, tab === "basic");
  // The fields stand once the draft's reads are in.
  const ready = base !== null && !!task;
  useEffect(() => {
    if (ready && focus === "policy") document.getElementById("project-policy-heading")?.scrollIntoView?.({ block: "start" });
  }, [ready, focus]);
  // The field a press on the save row's hint takes the eye to, once its tab is shown.
  const [toFix, setToFix] = useState<{ tab: ProjectTab; id: string } | null>(null);
  useEffect(() => {
    if (toFix?.tab !== tab) return;
    document.getElementById(toFix.id)?.focus();
    setToFix(null);
  }, [toFix, tab]);
  // The draft waits for all reads: any failing is said with a retry, never left as the skeleton.
  const failed = base === null ? [query, tasksSchema, scopedQuery, policiesQuery].filter((read) => read.isError) : [];
  // Models reads and saves on its own: what this draft waits for or failed to read is said on its own tabs.
  if (tab === "models" && (failed.length || base === null || !task)) return null;
  if (failed.length) return <SettingFailure what={t("settings.global.readError")} error={failed[0]!.error}
    retry={() => failed.forEach((read) => void read.refetch())} />;
  const fieldsHeading = { id: "project-fields", title: t("settings.tabs.fields"), note: t("project.fieldsNote"), help: <ContextHelp align="start" /> };
  if (base === null || !task) return tab !== "basic" ? <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={6} /></SettingPlaceholder>
    : <div>
      <SettingPlaceholder className="mb-6"><RegionSkeleton shape="settingRows" rows={6} /></SettingPlaceholder>
      {[{ id: "project-policy-heading", title: t("project.policy"), note: t("project.policyNote") }, fieldsHeading].map(heading =>
        <SettingSection key={heading.id} {...heading} spaced><SettingPlaceholder><RegionSkeleton shape="settingRows" rows={3} /></SettingPlaceholder></SettingSection>)}
    </div>;

  const scoped = draft.scoped ?? base.draft.scoped;
  const unreadable = unreadableLimits(scoped);
  const scopedRows = { resolved: resolvedUnder(scopedQuery.data?.settings ?? {}, moving ? scopedAbove.data?.settings : undefined), projects, draft: scoped, saved: base.draft.scoped,
    onChange: (next: typeof scoped) => form.setValue("scoped", next, { shouldDirty: true }) };
  // A project at the top inherits the app's default fields; one inside another, what that project uses.
  const inheritedFields = parentId === null ? [...DEFAULT_SCHEMA] : above.data?.fields;
  const inheritedFrom = parentId !== null && above.data?.from ? projects.find(({ id }) => id === above.data!.from)?.title ?? above.data.from : null;
  const fields = (draft.ownFields ? draft.fields : inheritedFields ?? draft.fields) ?? [];
  const issues = errors.root?.server || unconfirmed;
  const partNames = { title: t("project.name"), alias: t("project.alias"), summary: t("project.summary"), color: t("project.color"),
    parent: t("project.parent"), cwd: t("project.cwd"), policy: t("project.policy"), fields: t("settings.tabs.fields"), ownFields: t("settings.tabs.fields") };
  const differs = (now: unknown, was: unknown) => JSON.stringify(now) !== JSON.stringify(was);
  const changed = [...(Object.keys(partNames) as (keyof typeof partNames)[]).filter(part => differs(draft[part], base.draft[part])).map(part => partNames[part]),
    ...SCOPED_SETTING_KEYS.filter(key => differs(scoped[key], base.draft.scoped[key])).map(settingName)];
  const status = draftStatus({ saving: isSubmitting, silent: !!issues || form.blocked && !dirty, changed });
  // The first value that keeps the draft from being saved.
  const wrong: { tab: "basic" | "behavior"; id: string; name: string } | null = gone ? { tab: "basic", id: "project-parent", name: partNames.parent }
    : unreadable[0] ? { tab: "behavior", id: scopedFieldId(unreadable[0]), name: settingName(unreadable[0]) } : null;
  const fix = wrong && <Button variant="ref" data-project-fix={wrong.id} className="text-start text-warn decoration-current [word-break:auto-phrase]"
    onClick={() => { setToFix(wrong); onTab(wrong.tab); }}>
    {t(tab === wrong.tab ? "project.scoped.fixHere" : "project.scoped.fix", { tab: t(`project.tabs.${wrong.tab}`), name: wrong.name })}
  </Button>;
  return <FormProvider {...form}>
    {/* Basic stays mounted while another tab is shown, so its fields keep what was typed and a refusal finds them. */}
    <TabsContent value="basic" forceMount hidden={tab !== "basic"}>
    <div data-project-settings>
      {/* The fields hold still while a save is under way: what it answers is the base the next save starts from. */}
      <fieldset disabled={saving} data-project-fields className="m-0 min-w-0 border-0 p-0">
      <SettingList className="mb-6">
        <ProjectNameRow />
        <ProjectAliasRow />
        <ProjectSummaryRow />
        <SettingRow id="project-color" group label={t("project.color")} layout="stack">
          <ProjectColorField id="project-color" labelledBy="project-color-label" name={draft.title ?? project.title} value={draft.color}
            onChange={(color) => form.setValue("color", color, { shouldDirty: true })} />
        </SettingRow>
        <SettingRow id="project-parent" label={t("project.parent")} hint={t("project.parentHint")} layout="field"
          error={parentError}>
          <ParentProjectSelect id="project-parent" className="w-full read-only:text-ink" aria-describedby={parentError ? "project-parent-error" : "project-parent-hint"}
            aria-invalid={!!parentError} projects={parents} value={chosen}
            onChange={({ target }) => { form.clearErrors("parent"); form.setValue("parent", target.value, { shouldDirty: true }); }} />
        </SettingRow>
        <ProjectLocationRow project={placed} projects={projects} />
      </SettingList>
      <ProjectPolicySection row={{ opened: focus === "policy" || !base.draft.policy }} project={placed} projects={projects} problem={policyProblem} onProblemSettled={() => setPolicyProblem(null)} />
      {views ? <SchemaFields heading={fieldsHeading} fields={fields} own={draft.ownFields ?? false} saved={base.draft.ownFields ? base.draft.fields : null} views={views} inheritedFrom={inheritedFrom}
        inherited={inheritedFields}
        onChange={(next, own) => { form.setValue("fields", next, { shouldDirty: true }); form.setValue("ownFields", own, { shouldDirty: true }); }} />
        : <SettingSection {...fieldsHeading} spaced>
          {catalog.isError ? <SettingFailure what={t("fields.loadError")} error={catalog.error} retry={() => void catalog.refetch()} />
            : <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={4} /></SettingPlaceholder>}
        </SettingSection>}
      </fieldset>
      <ProjectArchiveSection project={{ id: project.id, title: task.title, hash: task.hash }} dirty={dirty} saving={saving}
        onArchived={onArchived} />
    </div>
    </TabsContent>
    {tab === "notifications" && <TabsContent value="notifications" forceMount>
      <fieldset disabled={saving} className="m-0 min-w-0 border-0 p-0"><ProjectNotificationRows {...scopedRows} /></fieldset>
    </TabsContent>}
    {tab === "behavior" && <TabsContent value="behavior" forceMount>
      <fieldset disabled={saving} className="m-0 min-w-0 border-0 p-0"><ProjectBehaviorRows {...scopedRows} /></fieldset>
    </TabsContent>}
    {actions && createPortal(<div data-project-save>
      {showReason && <ChangeReasonField id="project-reason" className="mb-2" value={reason} onChange={setReason} disabled={saving} />}
      <SettingsActions status={fix || status}
        issues={issues && <SettingsSaveError checkKey={checkKey} form={form} reread={reread} unconfirmed={unconfirmed} unproven={unproven} disabled={isSubmitting || pending} />}>
        <Button variant="outline" disabled={!dirty || saving} onClick={discard}>{t("settings.discard")}</Button>
        <SubmitButton form={form} disabled={!dirty || steady.disabled || saving || blocked || !!wrong}
          label={t("settings.server.save")} onClick={steady.press(() => void form.save())} />
      </SettingsActions>
    </div>, actions)}
  </FormProvider>;
}

/** A project's settings with what each inherits taken from `above`, the settings of a parent it is not saved in yet. */
function resolvedUnder(settings: Partial<ResolvedScopedSettings>, above: Partial<ResolvedScopedSettings> | undefined): Partial<ResolvedScopedSettings> {
  if (!above) return settings;
  return Object.fromEntries(SCOPED_SETTING_KEYS.flatMap(key => {
    const own = settings[key], from = above[key];
    return own ? [[key, from ? { ...own, inherited: { value: from.effective, source: from.source } } : own]] : [];
  }));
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
  return <SettingRow id="project-alias" layout="field" label={t("project.alias")} hint={t("project.aliasHint", { max: MAX_PROJECT_ALIAS_LENGTH })} error={errors.alias?.message}>
    <Input id="project-alias" dir="auto" autoComplete="off" maxLength={MAX_PROJECT_ALIAS_LENGTH}
      placeholder={t("project.aliasPlaceholder")} aria-invalid={!!errors.alias} {...register("alias")} />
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
export function ProjectLocationRow({ project, projects, rootHint, preview }: { project: Project; projects: WorkspaceInfo["projects"]; preview?: string;
  /** Where it is read before the person has chosen a folder (setup), a hint for the folder it falls back to. */
  rootHint?: (path: string) => string }) {
  const { t } = useTranslation("panels");
  const root = useWorkspaceInfo((info) => info.root);
  const { control, setValue, formState: { errors } } = useFormContext<ProjectDraft>();
  const cwd = useWatch({ control, name: "cwd" });
  const inherited = inheritedLocation(projects, project);
  // A path can run long, and the folder list opens under the box: it has the row's whole width, as the summary has.
  return <SettingRow id="project-location" label={t("project.cwd")} layout="stack"
    hint={inherited ? t("project.locationInherits", { path: inherited }) : (rootHint?.(root) ?? t("project.locationRoot"))} error={errors.cwd?.message}>
    <FolderInput id="project-location" value={preview ?? cwd} onChange={(value) => setValue("cwd", value, { shouldDirty: true })} />
  </SettingRow>;
}

/** One free text: what to write is the person's own; the example only suggests what helps (how to work, what not to do). */
export function ProjectPolicySection({ project, projects, note, unread, problem, onProblemSettled, row }: { project: Project; projects: WorkspaceInfo["projects"]; unread?: string;
  /** Why the last save left the policy unsaved, until the policy saved elsewhere is taken in its place. */
  problem: PolicyNotSaved | null; onProblemSettled: () => void;
  /** Where it is read before the project has any inside it (setup), a note that names only this project's agents. */
  note?: string;
  /** Where the policy is one of many settings, its box stands in a row that opens (from the start with `opened`). */
  row?: { opened: boolean } }) {
  const { t } = useTranslation("panels");
  const { control, register, resetField } = useFormContext<ProjectDraft>();
  const policy = useWatch({ control, name: "policy" }) ?? "";
  const editor = <>
    <PolicyEditor key={unread === undefined ? "draft" : "unread"} id="project-policy" project={project.id} aria-labelledby="project-policy-heading"
      length={unread === undefined ? [...policy].length : null}
      problem={problem ?? undefined} onTakeSaved={() => { resetField("policy"); onProblemSettled(); }}
      placeholder={unread ?? t("project.policyExample")}
      {...(unread === undefined ? register("policy") : { value: "", readOnly: true })} />
    <InheritedPolicies project={project} projects={projects} />
  </>;
  return <SettingSection id="project-policy-heading" title={t("project.policy")} note={note ?? t("project.policyNote")} spaced>
    <PolicyVersusAgentsMd />
    {row ? <SettingList><PolicyRow name={t("project.policyText")} length={[...policy].length} opened={row.opened} problem={problem}>{editor}</PolicyRow></SettingList> : editor}
  </SettingSection>;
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
