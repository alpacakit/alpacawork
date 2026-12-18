import { useSettingsFrame } from "./SettingsFrame";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { Controller, FormProvider, useFormContext, useFormState, useWatch, type FieldPath } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { /* DEFAULT_JEV_SETTINGS, */ DEFAULT_LIMITS, LIMIT_KEYS, LIMIT_MAXIMUM, LIMIT_MINIMUM, type ServerSettings } from "@alpacawork/contract";
import { SettingSection } from "@/components/settings/SettingSection";
import { SETTING_ROW_SIZE, SettingRow } from "@/components/settings/SettingRow";
import { Button } from "@/components/ui/button";
import { Caret, DisclosureSummary } from "@/components/ui/caret";
import { SettingsActions } from "@/components/settings/SettingsActions";
import { FieldError, FieldHint } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PendingRegion, ReadFailure } from "@/components/ui/loadable";
import { cn } from "@/lib/utils";
import { useSettingsDraft } from "./settings-leave";
import { AgentSettings } from './AgentSettings';
import { AiStack, stackHeadingId, stackTitleKey, type StackKind } from './AiStack';
import { activeStackRows, followAgentCards, pinStackOrder, savedStackRows, syncAiStacks, type StackRowDraft } from './ai-stack-draft';
import { AgentObservationsProvider } from './AgentSettingsExecutable';
import { EnvironmentFileLine, EnvironmentFileProblems, useEnvironmentFile } from './EnvironmentFile';
import { validateAgentsDraft, type AgentDraftIssue, type AgentsDraft } from './agent-settings-draft';
import { agentDraftIssueText } from './agent-settings-issues';
import { STACK_FIELDS, serverAgentDraftSchema, serverAgentsYaml, stackKind, type StackField } from './server-agent-draft';
import { ApiError, apiError } from "@/data/client";
import type { Issue } from "@alpacawork/contract/problem";
import { useAgentStatus, useServerSettings, useWorkspaceInfo, useWriteDisabled } from "@/data/queries";
import { useAnswerGuard } from "@/features/forms/answer-guard";
import { SubmitButton, useServerForm, type ServerForm } from "@/features/forms/server-form";
import { SettingsSaveError } from "./SettingsSaveError";
import { serverDraftActions } from "./server-draft-actions";
import { WorkspaceFolderLine } from "./WorkspaceFolderLine";
import { YamlTab } from "./YamlTab";
import { configYaml, rootChanges, serverDraft, type ServerDraft } from "./settings-draft";
import { useServerSettingsWrites } from "./server-settings-write";
import type { SettingsTab } from "@/state/dialog-store";

/** The settings tabs that show a part of the config.yaml draft: AI its stacks and agents, General its limits. */
const SERVER_DRAFT_TABS = ["ai", "general"] as const;
type ServerDraftTab = typeof SERVER_DRAFT_TABS[number];
export const showsServerDraft = (tab: SettingsTab): tab is ServerDraftTab => SERVER_DRAFT_TABS.some(value => value === tab);

function readableSettings(settings?: ServerSettings): settings is ServerSettings & { hash: string } {
  return Boolean(settings?.hash && !settings.error);
}

/** Where a part of the draft stands: the AI tab, or General's Advanced options. */
type DraftPlace = "ai" | "advanced";
/**
 * Each part of config.yaml the draft edits, by the name serve gives it (serverSettingsSchema): the draft field it is
 * drawn in and where that stands. A refused field is shown there, and an unsaved change is named by it.
 */
const DRAFT_PARTS = {
  limits: { field: "limits", place: "advanced" },
  agents: { field: "agents", place: "ai" },
  agentsText: { field: "agents", place: "ai" },
  aiStack: { field: "aiStack", place: "ai" },
  coordinatorAiStack: { field: "coordinatorAiStack", place: "ai" },
} as const satisfies Record<string, { field: keyof ServerDraft; place: DraftPlace }>;
const PLACE_ORDER: readonly DraftPlace[] = ["ai", "advanced"];
const partOf = (name: string) => Object.hasOwn(DRAFT_PARTS, name) ? DRAFT_PARTS[name as keyof typeof DRAFT_PARTS] : undefined;
/**
 * The draft field a path serve names stands for: a limit by its name, a stack's row by its number, the agents as a
 * whole (their cards say which value). None: said in the save row.
 */
function draftFieldOf(path: string): FieldPath<ServerDraft> | null | undefined {
  const [head = "", next, field] = path.split(".");
  const part = partOf(head);
  if (!part) return undefined;
  if (part.field === "limits") return next && (LIMIT_KEYS as readonly string[]).includes(next) ? `limits.${next}` as FieldPath<ServerDraft> : "limits";
  // An agent's command belongs to that card's control, which the AI tab draws from the refused issue itself.
  if (part.field === "agents") return field === "command" ? null : "agents";
  return next !== undefined && /^\d+$/.test(next) ? `${part.field}.${Number(next)}` as FieldPath<ServerDraft> : part.field;
}
/** Serve's command refusals, put on the card that owns the field rather than the save row. */
function refusedCommands(issues: readonly Issue[], agents: AgentsDraft): AgentDraftIssue[] {
  return issues.flatMap(issue => {
    const [head, name, field] = issue.path.split(".");
    if (head !== "agents" || field !== "command" || !name) return [];
    const agent = agents.agents.find(agent => agent.name === name);
    return agent ? [{ agentId: agent.id, field: "command" as const, message: issue.message, path: [name, "command"] }] : [];
  });
}

/** After the tab just shown has drawn. */
const afterPaint = (then: () => void) => requestAnimationFrame(() => requestAnimationFrame(then));

/** The first row of a stack that keeps a save back: brought into view, its control to fix focused. */
function focusStackIssue(field: StackField) {
  const stack = document.querySelector<HTMLElement>(`[data-ai-stack="${stackKind(field)}"]`);
  const target = stack?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? stack?.querySelector<HTMLElement>('[data-ai-stack-row][data-invalid] select')
    ?? stack?.querySelector<HTMLElement>('[data-slot="field-error"]');
  if (!target) return;
  target.scrollIntoView?.({ block: 'center' });
  if (!target.matches('select, input, button')) target.tabIndex = -1;
  target.focus({ preventScroll: true });
}

type ServerDraftContextValue = {
  form: ServerForm<ServerDraft>;
  ready: boolean;
  readFailure: ReactNode;
  saveNotice: string;
  recovery: { failure: ReactNode; unconfirmed: boolean; unproven: boolean } | null;
  actions: ReturnType<typeof serverDraftActions>;
  reload: () => Promise<void>;
  save: () => void;
  discard: () => void;
  /** Shows a refused stack's row to fix, in the AI tab. */
  showStack: (field: StackField) => void;
  advancedOpen: boolean;
  setAdvancedOpen: (open: boolean) => void;
  commandTimeoutUnavailable: boolean;
  environmentFile: ReturnType<typeof useEnvironmentFile>["data"];
  /** Serve's command refusal, shown by the card that owns the field until the draft changes. */
  agentRefusals: AgentDraftIssue[];
  clearAgentRefusals: () => void;
};
const ServerDraftContext = createContext<ServerDraftContextValue | null>(null);
const useServerDraft = () => {
  const state = useContext(ServerDraftContext);
  if (!state) throw new Error("useServerDraft outside ServerDraftProvider");
  return state;
};

/**
 * One draft for the settings dialog, backed by the config hash and the model roots' version stamps.
 * AI and General each show a part of it. A refused config save can focus a field in another tab.
 * `focusStack`: asked again each time its request (the dialog's request count) changes: that AI stack is brought into
 * view with its heading focused, once the settings are read.
 */
export function ServerDraftProvider({ show, focusStack, children }: {
  show: (tab: ServerDraftTab) => void; focusStack?: { kind: StackKind; request: number }; children: ReactNode;
}) {
  const { t } = useTranslation("panels");
  const server = useServerSettings(true);
  const loaded = readableSettings(server.data) ? server.data : undefined;
  const [baseline, setBaseline] = useState<ServerSettings | undefined>(() => loaded);
  const hash = baseline?.hash ?? null;
  const [saveNotice, setSaveNotice] = useState('');
  const [partialSave, setPartialSave] = useState(false);
  /** Serve's command refusal, kept until the draft changes or a save succeeds. */
  const [agentRefusals, setAgentRefusals] = useState<AgentDraftIssue[]>([]);
  const clearAgentRefusals = useCallback(() => setAgentRefusals([]), []);
  const environmentFile = useEnvironmentFile().data;
  const root = useWorkspaceInfo(info => info.root);
  const writeDisabled = useWriteDisabled();
  /** Advanced options start folded; a save their limits refuse opens them. */
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const writes = useServerSettingsWrites(root, 'server-settings');
  const form = useServerForm<ServerDraft>({ schema: serverAgentDraftSchema, issueField: draftFieldOf, defaultValues: baseline && serverDraft(baseline),
    submit: async valid => {
      if (!baseline || hash === null || writeDisabled || writes.busy) return false;
      const answer = capture();
      const agents = serverAgentsYaml(valid);
      if (!agents.ok) {
        form.setError('agents', { type: 'validate', message: t('agentSettings.errors.invalidValue') });
        return false;
      }
      const before = serverDraft(baseline, valid);
      const yaml = configYaml(valid);
      const previousAgents = serverAgentsYaml(before);
      const changes = rootChanges(baseline, valid, before);
      const edits = {
        ...(yaml !== configYaml(before) || agents.value !== (previousAgents.ok ? previousAgents.value : undefined)
          ? { config: { yaml, agents: agents.value, expected: hash } } : {}),
        ...(changes.length ? { roots: { changes } } : {}),
      };
      setAgentRefusals([]);
      setSaveNotice('');
      setPartialSave(false);
      const result = await writes.save(baseline, edits);
      if (answer.sameDraft() && (result.saved.length || !result.failed.length)) {
        const keepConfig = !!edits.config && !result.saved.includes('config');
        const keepRoots = !!edits.roots && !result.saved.includes('roots');
        applySettings(result.settings, { config: keepConfig, roots: keepRoots });
        if (result.failed.length && result.saved.length) {
          setPartialSave(true);
          setSaveNotice(result.saved.includes('config') ? t('settings.server.configSaved') : t('settings.server.rootsSaved'));
        }
      }
      const first = result.failed.find(part => part.error instanceof ApiError && part.error.retry === 'check') ?? result.failed[0];
      if (!first) return;
      const { error } = first;
      if (error instanceof ApiError && valid.agents.ok && first.part === 'config') {
        const refused = refusedCommands(error.issues, valid.agents.value);
        if (refused.length) {
          setAgentRefusals(refused);
          show('ai');
          afterPaint(() => form.setFocus('agents'));
        }
      }
      if (result.failed.length > 1) setSaveNotice(t('settings.server.bothFailed'));
      else if (!result.saved.length) setSaveNotice(first.part === 'config' ? t('settings.server.configFailed') : t('settings.server.rootsFailed'));
      throw error;
    },
  });
  const capture = useAnswerGuard(form);
  const [reloadKind, setReloadKind] = useState<"read" | "check" | null>(null);
  const { isSubmitting, isDirty } = useFormState({ control: form.control });
  const { getValues, reset, setValue } = form;
  const applySettings = useCallback((settings: ServerSettings, keep?: { config: boolean; roots: boolean }) => {
    const previous = getValues();
    reset(serverDraft(settings, previous));
    if (keep?.config) {
      setValue('agents', previous.agents, { shouldDirty: true });
      setValue('limits', previous.limits, { shouldDirty: true });
    }
    if (keep?.roots) for (const field of STACK_FIELDS) setValue(field, previous[field], { shouldDirty: true });
    setBaseline(settings);
    setAgentRefusals([]);
  }, [getValues, reset, setValue]);
  const ready = hash !== null;
  // A cached copy opens the editor. Only a clean draft can pick up a new baseline in the background.
  // Edits keep their original hash for the conflict check, and uncertain writes still need explicit recovery.
  const canRefresh = !isDirty && !isSubmitting && !reloadKind && !writes.busy && !form.blocked;
  useEffect(() => {
    if (loaded && (!ready || canRefresh && (loaded.hash !== hash || STACK_FIELDS.some(field => {
      const root = loaded.modelRoots[stackKind(field)], previous = baseline?.modelRoots[stackKind(field)];
      return root.activeVersion !== previous?.activeVersion || root.latestVersion !== previous?.latestVersion;
    }))))
      applySettings(loaded);
  }, [loaded, hash, baseline, ready, canRefresh, applySettings]);

  const actions = serverDraftActions({ dirty: isDirty, writeDisabled, awaited: isSubmitting || reloadKind !== null, writes });
  const focusKind = focusStack?.kind, focusRequest = focusStack?.request;
  useEffect(() => {
    if (focusKind === undefined || !ready) return;
    afterPaint(() => {
      const heading = document.getElementById(stackHeadingId(focusKind));
      heading?.closest('section')?.scrollIntoView?.({ block: 'start' });
      heading?.focus({ preventScroll: true });
    });
  }, [focusKind, focusRequest, ready]);

  const showStack = (field: StackField) => { show("ai"); afterPaint(() => focusStackIssue(field)); };
  /**
   * The one way a refused save is shown, from either save row and for the screen's own check or serve's: the agents and
   * the stacks in the AI tab come first, as they stand first there; then the limits, in General's Advanced options.
   */
  const showRefusal = () => {
    const refused = (name: Parameters<typeof form.getFieldState>[0]) => form.getFieldState(name).invalid;
    const stack = STACK_FIELDS.find(refused);
    if (refused('agents')) {
      show("ai");
      // A card the screen finds wrong takes the focus; a refusal only serve gave stands under the cards.
      afterPaint(() => {
        form.setFocus('agents');
        if (document.getElementById('server-agents')?.contains(document.activeElement)) return;
        const said = document.querySelector<HTMLElement>('[data-agents-refused]');
        said?.scrollIntoView?.({ block: 'center' });
        said?.focus({ preventScroll: true });
      });
    }
    else if (stack) showStack(stack);
    else if (refused('limits')) {
      const limit = LIMIT_KEYS.find(name => refused(`limits.${name}`));
      setAdvancedOpen(true);
      show("general");
      // Brought into view first: the tab just shown starts at its top.
      if (limit) afterPaint(() => {
        const field = document.getElementById(`limit-${limit}`);
        field?.scrollIntoView?.({ block: 'center' });
        field?.focus({ preventScroll: true });
      });
    }
  };
  const save = () => void form.save().then(saved => { if (!saved) showRefusal(); });
  // A stale baseline or an unknown write still needs recovery after its local edits are discarded.
  const discard = () => { form.reset(undefined, { keepErrors: form.blocked }); clearAgentRefusals(); setSaveNotice(''); setPartialSave(false); };
  useSettingsDraft({ dirty: isDirty, busy: !actions.reread, tabs: SERVER_DRAFT_TABS, discard });

  // Marked while it runs, so neither place reads again or saves meanwhile.
  const reload = async () => {
    setReloadKind(writes.unconfirmed ? "check" : "read");
    try {
      const answer = capture();
      const dirty = form.formState.dirtyFields;
      const keep = { config: partialSave && !!(dirty.agents || dirty.limits), roots: partialSave && STACK_FIELDS.some(field => !!dirty[field]) };
      if (writes.unconfirmed && await writes.check(form, edit => {
        if ('changes' in edit) keep.roots = false;
        else keep.config = false;
      }) === "retained") return;
      const latest = await server.refetch();
      if (!latest.isSuccess || !readableSettings(latest.data) || !answer.sameDraft()) return;
      writes.clear(form);
      applySettings(latest.data, keep);
      setSaveNotice('');
      setPartialSave(false);
    } finally { setReloadKind(null); }
  };
  const fileError = server.isSuccess ? server.data.error : undefined;
  const readError = server.error ?? (fileError ? apiError(fileError) : null);
  // Acquire the draft before offering save recovery. After that, the footer owns its action and any read failure.
  const unconfirmed = writes.unconfirmed || reloadKind === "check";
  const recoveringSave = ready && (form.blocked || unconfirmed);
  const readFailure = readError && <ReadFailure what={t(fileError ? "settings.server.readError" : "settings.personal.loadError")} error={readError}
    retry={recoveringSave ? undefined : () => void server.refetch()} disabled={server.isFetching || !actions.reread} />;
  const recovery = recoveringSave ? { failure: readFailure, unconfirmed, unproven: writes.unproven } : null;

  return <ServerDraftContext.Provider value={{ form, ready, actions, reload,
    readFailure: recovery ? null : readFailure, recovery, saveNotice, save, discard, showStack, advancedOpen, setAdvancedOpen,
    environmentFile, commandTimeoutUnavailable: loaded?.commandTimeoutUnavailable === true, agentRefusals, clearAgentRefusals }}>
    <FormProvider {...form}>{children}</FormProvider>
  </ServerDraftContext.Provider>;
}

/** One action row for the server draft, shown with either of its editors. */
export function ServerDraftFooter({ tab }: { tab: ServerDraftTab }) {
  const { t } = useTranslation("panels");
  const { Footer, keepIdleActions } = useSettingsFrame();
  const { form, actions, reload, recovery, saveNotice, save, discard, showStack, ready, advancedOpen } = useServerDraft();
  const { isDirty, isSubmitting, isSubmitSuccessful, errors, dirtyFields } = useFormState({ control: form.control });
  const hasIssues = errors.root?.server || recovery?.unconfirmed || recovery?.failure || STACK_FIELDS.some(field => errors[field]);
  if (!ready || (!isDirty && !recovery && (keepIdleActions ? tab === "general" && !advancedOpen : !isSubmitting && !isSubmitSuccessful && !hasIssues))) return null;

  const unconfirmed = recovery?.unconfirmed ?? false;
  const changed = PLACE_ORDER.filter(place => Object.keys(dirtyFields).some(name => partOf(name)?.place === place));
  const placeName = (place: DraftPlace) => place === "ai" ? t("settings.tabs.ai") : `${t("settings.tabs.general")} → ${t("settings.server.advanced")}`;
  let status = "";
  if (isSubmitting) status = t("settings.personal.saving");
  else if (!unconfirmed && isDirty) status = changed.length
    ? t("settings.status.dirtyIn", { places: changed.map(placeName).join(t("settings.status.placeSeparator")) }) : t("settings.status.dirty");
  else if (!recovery) status = t("settings.status.saved");
  return <Footer data-settings-foot>
    <SettingsActions status={status} issues={(hasIssues || saveNotice) && <>
      {saveNotice && <FieldHint role="status">{saveNotice}</FieldHint>}
      <SettingsSaveError form={form} reread={reload} unconfirmed={unconfirmed} unproven={recovery?.unproven ?? false} disabled={!actions.reread} />
      {recovery?.failure}
      {STACK_FIELDS.map(field => errors[field] && <FieldError key={field} data-ai-stack-refused={stackKind(field)} className="mt-type-close">
        {t('agentSettings.aiStack.saveRefused', { list: t(stackTitleKey(stackKind(field))) })}{' '}
        <Button type="button" variant="ref" onClick={() => showStack(field)}>{t('agentSettings.aiStack.showRow')}</Button></FieldError>)}
    </>}>
      <Button type="button" variant="outline" disabled={!actions.discard} onClick={discard}>{t("settings.discard")}</Button>
      <SubmitButton form={form} disabled={!actions.save} label={t("settings.server.save")} onClick={save} />
    </SettingsActions>
  </Footer>;
}

/**
 * The AI tab: the draft's AI stacks (tasks', then the input's) and the agents their rows pick from, for every project
 * alike. When config.yaml can't be read, the folder it is read from stands under the failure.
 */
export function AiSettingsTab() {
  const { t } = useTranslation("panels");
  const { ready, readFailure, actions, environmentFile } = useServerDraft();
  if (!ready) return <>{readFailure ? <>{readFailure}<WorkspaceFolderLine /></>
    : <PendingRegion pending shape="settingsAi" />}</>;
  return <>
    {readFailure}
    <EnvironmentFileProblems file={environmentFile} />
    <AiFields disabled={!actions.edit} environmentFile={environmentFile?.path} />
    <FieldHint className="mt-4">{t("settings.server.effect")}</FieldHint>
  </>;
}

function AiFields({ disabled, environmentFile }: { disabled: boolean; environmentFile: string | undefined }) {
  const { t } = useTranslation("panels");
  const { control, getValues, setValue } = useFormContext<ServerDraft>();
  const draft = useWatch({ control }) as ServerDraft;
  const { errors } = useFormState({ control });
  const { agentRefusals, clearAgentRefusals } = useServerDraft();
  // Read beside the form, not before it: it waits on each agent's own checks.
  const status = useAgentStatus().data;
  const reportedContext = useServerSettings().data?.reportedContext;
  const agentIssues = draft.agents.ok ? [...validateAgentsDraft(draft.agents.value), ...agentRefusals] : draft.agents.issues;
  const updateStacks = (agents: AgentsDraft, rows: (field: StackField) => StackRowDraft[]) => {
    const next = syncAiStacks({ aiStack: rows('aiStack'), coordinatorAiStack: rows('coordinatorAiStack') }, agents.agents, draft.fixed);
    for (const field of STACK_FIELDS) setValue(field, next[field], { shouldDirty: true, shouldValidate: true });
  };
  // What serve refused in a stack (draftFieldOf): by row when it named one, else the stack as a whole.
  const refusal = (name: StackField) => errors[name] as { message?: string; type?: string } | (({ message?: string } | undefined)[]) | undefined;
  const refusedRows = (name: StackField, rows: StackRowDraft[]) => {
    const refused = refusal(name);
    return Array.isArray(refused)
      ? new Map(savedStackRows(rows).map((row, index) => [row.id, refused[index]?.message] as const))
      : undefined;
  };
  const refusedStack = (name: StackField) => { const refused = refusal(name); return refused && !Array.isArray(refused) && refused.type === 'server' ? refused.message : undefined; };
  return <div id="server-agents">
    {/* Initial release: keep the Decision API fields for later (with SettingSection, register and DEFAULT_JEV_SETTINGS).
    <SettingSection id="server-jev" title={t("settings.server.jev.title")} note={t("settings.server.jev.note")}>
      <SettingRow id="jev-endpoint" label={t("settings.server.jev.endpoint")} hint={t("settings.server.jev.endpointHint")}
        error={errors.jev?.endpoint ? t("settings.server.jev.problem.endpoint") : undefined}>
        <Input id="jev-endpoint" inputMode="url" spellCheck={false} aria-invalid={!!errors.jev?.endpoint}
          className="w-80 max-w-[50vw] min-w-0" {...register("jev.endpoint")} />
      </SettingRow>
      <SettingRow id="jev-model" label={t("settings.server.jev.model")} hint={t("settings.server.defaultHint", { value: DEFAULT_JEV_SETTINGS.model })}
        error={errors.jev?.model ? t("settings.server.jev.problem.model") : undefined}>
        <Input id="jev-model" spellCheck={false} aria-invalid={!!errors.jev?.model} className="w-48 max-w-[50vw] min-w-0" {...register("jev.model")} />
      </SettingRow>
      <SettingRow id="jev-key-env" label={t("settings.server.jev.keyEnv")} hint={t("settings.server.jev.keyEnvHint")}
        error={errors.jev?.api_key_env ? t("settings.server.jev.problem.keyEnv") : undefined}>
        <Input id="jev-key-env" spellCheck={false} aria-invalid={!!errors.jev?.api_key_env} className="w-48 max-w-[50vw] min-w-0 font-mono"
          {...register("jev.api_key_env")} />
      </SettingRow>
    </SettingSection>
    */}
    {/* The stacks the agents run in (tasks', then the input's), above the agents whose choices their rows pick from. */}
    {draft.agents.ok && STACK_FIELDS.map(name => <fieldset key={name} disabled={disabled} className="mb-4 min-w-0 border-0 p-0"><Controller name={name} control={control} render={({ field }) =>
      <AiStack kind={stackKind(name)} fixed={draft.fixed[stackKind(name)]} rows={draft.agents.ok ? activeStackRows(field.value, draft.agents.value.agents) : field.value}
        agents={draft.agents.ok ? draft.agents.value.agents : []} onChange={rows => {
          if (!draft.agents.ok) return;
          const agents = draft.agents.value;
          updateStacks(agents, key => key === name ? pinStackOrder(rows, field.value, agents.agents) : getValues(key));
        }}
        refusedRows={refusedRows(name, field.value)} refused={refusedStack(name)} />} /></fieldset>)}
    <Controller name="agents" control={control} render={({ field }) => field.value.ok
      ? <AgentObservationsProvider value={status && !status.error ? status : undefined}>
        <AgentSettings ref={field.ref} draft={field.value.value} issues={agentIssues} disabled={disabled} environmentFile={environmentFile} reportedContext={reportedContext}
          onChange={value => {
            clearAgentRefusals();
            const before = field.value;
            field.onChange({ ok: true, value });
            updateStacks(value, key => {
              const rows = getValues(key);
              return before.ok ? followAgentCards(rows, before.value, value) : rows;
            });
          }} /></AgentObservationsProvider>
      : <FieldError ref={field.ref} tabIndex={-1}>{agentIssues.map(issue => agentDraftIssueText(issue, t)).join('\n')}</FieldError>} />
    {errors.agents && agentIssues.length === 0 && <FieldError data-agents-refused tabIndex={-1}>
      {errors.agents.type === 'server' && errors.agents.message ? errors.agents.message : t('agentSettings.errors.invalidValue')}</FieldError>}
  </div>;
}

/**
 * General's Advanced options, folded and for whoever runs the server: the draft's run limits, the YAML a save writes,
 * and the effects of saving the draft.
 */
export function AdvancedServerOptions() {
  const { t } = useTranslation("panels");
  const { ready, readFailure, advancedOpen, setAdvancedOpen } = useServerDraft();
  return <details id="server-advanced" className="border-t border-line" open={advancedOpen}
    onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}>
    {/* Closed, the fold is a row of the tab's list: the same line over it and the same height. */}
    <DisclosureSummary className={cn(SETTING_ROW_SIZE, "flex-wrap content-center gap-x-2 text-base font-semibold")}>
      <Caret open={advancedOpen} />{t("settings.server.advanced")}</DisclosureSummary>
    <FieldHint>{t("settings.server.advancedNote")}</FieldHint>
    <div className="mt-2 pb-6">
      {readFailure}
      {ready ? <>
        <LimitFields />
        <ServerYamlExample />
        <FieldHint className="mt-3">{t("settings.server.effect")}</FieldHint>
      </> : <PendingRegion pending={!readFailure} shape="settingRows" />}
    </div>
  </details>;
}

function LimitFields() {
  const { t } = useTranslation("panels");
  const { register } = useFormContext<ServerDraft>();
  const { errors } = useFormState<ServerDraft>();
  const { actions, commandTimeoutUnavailable } = useServerDraft();
  // A fieldset holds the fields still without dropping their values from the draft, as the AI tab's do.
  return <SettingSection id="server-limits" title={t("settings.server.limits")} sub><fieldset disabled={!actions.edit} className="m-0 flex min-w-0 flex-col border-0 p-0">
    {LIMIT_KEYS.map((limitName) => {
      const id = `limit-${limitName}`;
      const issue = errors.limits?.[limitName];
      const unavailable = commandTimeoutUnavailable && limitName === 'coordinator_command_seconds';
      const max = (LIMIT_MAXIMUM as Partial<Record<typeof limitName, number>>)[limitName] ?? null;
      const range = { min: LIMIT_MINIMUM[limitName], max, value: DEFAULT_LIMITS[limitName] };
      return <SettingRow key={limitName} id={id} label={t(`settings.server.limit.${limitName}`)}
        hint={t(unavailable ? "settings.server.commandSecondsUnavailable" : limitName === "coordinator_command_seconds" ? "settings.server.commandSecondsHint" : limitName === "run_minutes" ? "settings.server.runMinutesHint" : limitName === "attachment_mib" ? "settings.server.attachmentHint"
          : "settings.server.defaultHint", range)}
        error={issue ? range.max === null ? t("settings.server.problem.minimum", { value: range.min })
          : t("settings.server.problem.range", range) : undefined}>
        <Input id={id} type="number" inputMode="numeric" aria-invalid={!!issue} className="w-28 text-right tabular-nums"
          {...register(`limits.${limitName}`, { valueAsNumber: true })} disabled={unavailable} />
      </SettingRow>;
    })}
  </fieldset></SettingSection>;
}

function ServerYamlExample() {
  const { t } = useTranslation('panels');
  const draft = useWatch<ServerDraft>() as ServerDraft;
  const [open, setOpen] = useState(false);
  const agents = open ? serverAgentsYaml(draft) : undefined;
  return <details className="mt-6 text-base" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary className="gap-x-2 text-sm text-muted hover:text-ink"><Caret open={open} />{t('settings.server.yamlExample')}</DisclosureSummary>
    {agents && (agents.ok ? <YamlTab yaml={`${configYaml(draft)}${agents.value}`} /> : <FieldError>{t('agentSettings.errors.invalidValue')}</FieldError>)}
  </details>;
}

/** The folder this server reads and its environment file, at the foot of General: looked up, not set. */
export function ServerFolderLines() {
  const environmentFile = useEnvironmentFile().data;
  return <><WorkspaceFolderLine /><EnvironmentFileLine file={environmentFile} /></>;
}
