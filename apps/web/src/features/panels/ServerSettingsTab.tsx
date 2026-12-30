import { SettingsFooter } from "./SettingsFrame";
import { createContext, Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { Controller, FormProvider, useFormContext, useFormState, useWatch, type FieldPath } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { /* DEFAULT_JEV_SETTINGS, */ DEFAULT_LIMITS, LIMIT_KEYS, LIMIT_MAXIMUM, LIMIT_MINIMUM, serverAgentChoicesSchema, type ServerSettings } from "@alpacawork/contract";
import { SettingPlaceholder } from "@/components/settings/SettingPlaceholder";
import { SettingList } from "@/components/settings/SettingList";
import { SettingGroupLabel } from "@/components/settings/SettingGroupLabel";
import { SettingSection } from "@/components/settings/SettingSection";
import { SettingRow } from "@/components/settings/SettingRow";
import { SettingDisclosure } from "@/components/settings/SettingDisclosure";
import { SettingFailure } from "@/components/settings/SettingReadFailure";
import { Button } from "@/components/ui/button";
import { SettingsActions, useDraftStatus } from "@/components/settings/SettingsActions";
import { useSteadySend } from "@/data/send-wait";
import { notify } from "@/lib/notify";
import { FieldError, FieldHint } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PendingRegion } from "@/components/ui/loadable";
import { useHoldsOpening } from "@/components/ui/skeleton";
import { useSettingsDraft } from "./settings-leave";
import { AgentSettings } from './AgentSettings';
import { AgentObservationsProvider } from './AgentSettingsExecutable';
import { EnvironmentFileLine, EnvironmentFileProblems, useEnvironmentFile } from './EnvironmentFile';
import { changedAgents, validateAgentsDraft, type AgentDraftIssue, type AgentsDraft } from './agent-settings-draft';
import { agentDraftIssueText } from './agent-settings-issues';
import { serverConfigSchema, serverAgentsYaml } from './server-agent-draft';
import { commandRoute } from '@alpacawork/contract/command-path';
import { useQueryClient } from '@tanstack/react-query';
import { api, resources } from '@/data/resources';
import { ApiError, apiError } from "@/data/client";
import type { Issue } from "@alpacawork/contract/problem";
import { useAgentStatus, useServerSettings, useWorkspaceInfo, useWorkspaceWritable, useWriteDisabled } from "@/data/queries";
import { useAnswerGuard } from "@/features/forms/answer-guard";
import { SubmitButton, useServerForm, type ServerForm } from "@/features/forms/server-form";
import { SettingsSaveError } from "./SettingsSaveError";
import { serverDraftActions } from "./server-draft-actions";
import { WorkspaceFolderLine } from "./WorkspaceFolderLine";
import { YamlTab } from "./YamlTab";
import { configYaml, serverConfigDraft, type ServerDraft } from "./settings-draft";
import { serverSettingsFailureNotice, useServerSettingsWrites } from "./server-settings-write";
import type { SettingsTab } from "@/state/dialog-store";

/** The settings tabs that show a part of the config.yaml draft: AI its agents, General its limits. */
const SERVER_DRAFT_TABS = ["ai", "general"] as const;
type ServerDraftTab = typeof SERVER_DRAFT_TABS[number];
export const showsServerDraft = (tab: SettingsTab): tab is ServerDraftTab => SERVER_DRAFT_TABS.some(value => value === tab);

function readableSettings(settings?: ServerSettings): settings is ServerSettings & { hash: string } {
  return Boolean(settings?.hash && !settings.error);
}

type ConfigDraft = Pick<ServerDraft, 'agents' | 'limits'>;
/** The draft field that holds each part of config.yaml the draft edits, by the name serve gives the part (serverSettingsSchema). */
const DRAFT_FIELDS: Readonly<Record<string, keyof ConfigDraft>> = { limits: "limits", agents: "agents", agentsText: "agents" };
/**
 * The draft field a path serve names stands for: a limit by its name, the agents as a
 * whole (their cards say which value). None: said in the save row.
 */
function draftFieldOf(path: string): FieldPath<ConfigDraft> | null | undefined {
  const [head = "", next, field] = path.split(".");
  const part = Object.hasOwn(DRAFT_FIELDS, head) ? DRAFT_FIELDS[head] : undefined;
  if (!part) return undefined;
  if (part === "limits") return next && (LIMIT_KEYS as readonly string[]).includes(next) ? `limits.${next}` as FieldPath<ConfigDraft> : "limits";
  // An agent's command belongs to that card's control, which the Agents tab draws from the refused issue itself.
  return field === "command" ? null : "agents";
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

type ServerDraftContextValue = {
  form: ServerForm<ConfigDraft>;
  ready: boolean;
  /** What the draft changes, by name: the one answer to whether it is unsaved. */
  changed: readonly string[];
  readFailure: ReactNode;
  saveNotice: string;
  recovery: { checkKey?: string; failure: ReactNode; unconfirmed: boolean; unproven: boolean } | null;
  actions: ReturnType<typeof serverDraftActions>;
  reload: () => Promise<void>;
  save: () => void;
  discard: () => void;
  commandTimeoutUnavailable: boolean;
  environmentFile: ReturnType<typeof useEnvironmentFile>;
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

export function ServerDraftProvider({ show, children, readDraft, readConfig }: {
  readDraft: boolean; readConfig: boolean;
  show: (tab: ServerDraftTab) => void; children: ReactNode;
}) {
  const { t } = useTranslation("panels");
  const server = useServerSettings(true, readConfig);
  const loaded = readableSettings(server.data) ? server.data : undefined;
  const [baseline, setBaseline] = useState<ServerSettings | undefined>(() => loaded);
  const hash = baseline?.hash ?? null;
  const [saveNotice, setSaveNotice] = useState('');
  /** Serve's command refusal, kept until the draft changes or a save succeeds. */
  const [agentRefusals, setAgentRefusals] = useState<AgentDraftIssue[]>([]);
  const clearAgentRefusals = useCallback(() => setAgentRefusals([]), []);
  const environmentFile = useEnvironmentFile(readDraft);
  const root = useWorkspaceInfo(info => info.root);
  const writeDisabled = useWriteDisabled();
  const writes = useServerSettingsWrites(root, 'server-settings');
  // The form takes its defaults once, and reading them checks the whole agents YAML: not again at each redraw.
  const [firstDraft] = useState(() => baseline && serverConfigDraft(baseline));
  const form = useServerForm<ConfigDraft>({ schema: serverConfigSchema, issueField: draftFieldOf, defaultValues: firstDraft,
    submit: async valid => {
      if (!baseline || hash === null || writeDisabled || writes.busy) return false;
      const answer = capture();
      const agents = serverAgentsYaml(valid, loaded?.modelLists);
      if (!agents.ok) {
        form.setError('agents', { type: 'validate', message: t('agentSettings.errors.invalidValue') });
        return false;
      }
      const before = serverConfigDraft(baseline);
      const yaml = configYaml(valid);
      const previousAgents = serverAgentsYaml(before);
      const edits = {
        ...(yaml !== configYaml(before) || agents.value !== (previousAgents.ok ? previousAgents.value : undefined)
          ? { config: { yaml, agents: agents.value, expected: hash } } : {}),
      };
      setAgentRefusals([]);
      setSaveNotice('');
      const result = await writes.save(baseline, edits);
      if (answer.sameDraft() && (result.saved.length || !result.failed.length)) {
        applySettings(result.settings);
      }
      const first = result.failed.find(part => part.error instanceof ApiError && part.error.retry === 'check') ?? result.failed[0];
      if (!first) {
        saySaved();
        return;
      }
      const notice = serverSettingsFailureNotice(result, t);
      if (notice && (!result.saved.length || answer.sameDraft())) setSaveNotice(notice);
      const { error } = first;
      if (error instanceof ApiError && valid.agents.ok && first.part === 'config') {
        const refused = refusedCommands(error.issues, valid.agents.value);
        if (refused.length) {
          setAgentRefusals(refused);
          show('ai');
          afterPaint(() => form.setFocus('agents'));
        }
      }
      throw error;
    },
  });
  const capture = useAnswerGuard(form);
  const [reloadKind, setReloadKind] = useState<"read" | "check" | null>(null);
  const { isSubmitting, defaultValues } = useFormState({ control: form.control });
  const values = useWatch({ control: form.control }) as ConfigDraft;
  const [agentChanges, limitChanges] = useMemo(() => {
    const was = defaultValues as ConfigDraft | undefined;
    return was?.agents && values.agents ? [changedAgents(was.agents, values.agents),
      LIMIT_KEYS.filter(name => !Object.is(values.limits[name], was.limits[name])).map(name => t(`settings.server.limit.${name}`))] : [[], []];
  }, [defaultValues, values, t]);
  const changed = [...agentChanges, ...limitChanges];
  const dirty = changed.length > 0;
  // A save checked after the page was loaded again no longer holds which part it changed.
  const saySaved = () => void notify.success(agentChanges.length && !limitChanges.length ? t('settings.server.aiSaved')
    : limitChanges.length && !agentChanges.length ? t('settings.server.limitsSaved') : t('settings.server.saved'));
  const { reset } = form;
  const applySettings = useCallback((settings: ServerSettings) => {
    reset(serverConfigDraft(settings));
    setBaseline(settings);
    setAgentRefusals([]);
  }, [reset]);
  const ready = hash !== null;
  // A cached copy opens the editor. Only a clean draft can pick up a new baseline in the background.
  // Edits keep their original hash for the conflict check, and uncertain writes still need explicit recovery.
  const canRefresh = !dirty && !isSubmitting && !reloadKind && !writes.busy && !form.blocked;
  useEffect(() => {
    if (loaded && (!ready || canRefresh && loaded.hash !== hash))
      applySettings(loaded);
  }, [loaded, hash, baseline, ready, canRefresh, applySettings]);

  const actions = serverDraftActions({ dirty, writable: useWorkspaceWritable(), awaited: isSubmitting || reloadKind !== null, writes });
  const showRefusal = () => {
    const refused = (name: Parameters<typeof form.getFieldState>[0]) => form.getFieldState(name).invalid;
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
    else if (refused('limits')) {
      const limit = LIMIT_KEYS.find(name => refused(`limits.${name}`));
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
  const discard = () => { form.reset(undefined, { keepErrors: form.blocked }); clearAgentRefusals(); setSaveNotice(''); };
  useSettingsDraft({ dirty, busy: !actions.reread, tabs: SERVER_DRAFT_TABS, discard });

  // Marked while it runs, so neither place reads again or saves meanwhile.
  const reload = async () => {
    setReloadKind(writes.unconfirmed ? "check" : "read");
    try {
      const answer = capture();
      const checked = writes.unconfirmed ? await writes.check(form) : undefined;
      if (checked === "retained") return;
      if (checked === "complete") saySaved();
      const latest = await server.refetch();
      if (!latest.isSuccess || !readableSettings(latest.data) || !answer.sameDraft()) return;
      writes.clear(form);
      applySettings(latest.data);
      setSaveNotice('');
    } finally { setReloadKind(null); }
  };
  const fileError = server.isSuccess ? server.data.error : undefined;
  const readError = server.error ?? (fileError ? apiError(fileError) : null);
  // Acquire the draft before offering save recovery. After that, the footer owns its action and any read failure.
  const unconfirmed = writes.unconfirmed || reloadKind === "check";
  const recoveringSave = ready && (form.blocked || unconfirmed);
  const readFailure = readError && <SettingFailure what={t(fileError ? "settings.server.readError" : "settings.personal.loadError")} error={readError}
    retry={recoveringSave ? undefined : () => void server.refetch()} disabled={server.isFetching || !actions.reread} />;
  const recovery = recoveringSave ? { checkKey: writes.checkKey, failure: readFailure, unconfirmed, unproven: writes.unproven } : null;

  return <ServerDraftContext.Provider value={{ form, ready, changed, actions, reload,
    readFailure: recovery ? null : readFailure, recovery, saveNotice, save, discard,
    environmentFile, commandTimeoutUnavailable: loaded?.commandTimeoutUnavailable === true, agentRefusals, clearAgentRefusals }}>
    <FormProvider {...form}>{children}</FormProvider>
  </ServerDraftContext.Provider>;
}

/**
 * One action row for the server draft. It stands on the Agents tab, all of which it saves; on General, where most settings
 * apply at once, only while the draft has something to say.
 */
export function ServerDraftFooter({ tab }: { tab: ServerDraftTab }) {
  const { t } = useTranslation("panels");
  const { form, changed, actions, reload, recovery, saveNotice, save, discard, ready } = useServerDraft();
  const { isSubmitting, errors } = useFormState({ control: form.control });
  const hasIssues = errors.root?.server || recovery?.unconfirmed || recovery?.failure;
  const draftStatus = useDraftStatus();
  const drafted = useWatch({ control: form.control });
  const steady = useSteadySend(useWriteDisabled(), () => drafted);
  const stands = ready && (tab === "ai" || changed.length > 0 || !!recovery || isSubmitting || !!hasIssues);
  // Coming up under a field being typed in takes room from the page: the field's row stays in view.
  useLayoutEffect(() => {
    if (stands) document.activeElement?.closest('[data-slot="setting-row"]')?.scrollIntoView?.({ block: "nearest" });
  }, [stands]);
  if (!stands) return null;

  const unconfirmed = recovery?.unconfirmed ?? false;
  const status = draftStatus({ saving: isSubmitting, silent: !!saveNotice || !!errors.root?.server || unconfirmed || !!recovery && !changed.length,
    changed });
  return <SettingsFooter data-settings-foot>
    <SettingsActions status={status} issues={(hasIssues || saveNotice) && <>
      {/* Announced by the refusal's own alert where there is one. */}
      {saveNotice && <FieldHint role={errors.root?.server ? undefined : "status"}>{saveNotice}</FieldHint>}
      <SettingsSaveError checkKey={recovery?.checkKey} form={form} reread={reload} unconfirmed={unconfirmed} unproven={recovery?.unproven ?? false} disabled={!actions.reread} />
      {recovery?.failure}
    </>}>
      <Button type="button" variant="outline" disabled={!actions.discard} onClick={discard}>{t("settings.discard")}</Button>
      <SubmitButton form={form} disabled={!actions.save || steady.disabled} label={t("settings.server.save")} onClick={steady.press(save)} />
    </SettingsActions>
  </SettingsFooter>;
}

/**
 * Agent profiles and their executable settings.
 */
export function AiSettingsTab() {
  const { ready, readFailure, actions, environmentFile: { data: environmentFile, isLoading: environmentFileLoading }, form } = useServerDraft();
  useHoldsOpening(environmentFileLoading);
  // Read beside the form, not as part of it: it waits on each agent's own checks.
  const status = useAgentStatus();
  // A refused save from General needs its field immediately, even on the first visit during inspection.
  const { errors } = useFormState({ control: form.control, name: "agents" });
  const [editing, setEditing] = useState(false);
  if (errors.agents && !editing) setEditing(true);
  if (!ready && readFailure) return <>{readFailure}<SettingList className="mt-4"><WorkspaceFolderLine /></SettingList></>;
  // The agents found on this PC and what is wrong with each take their places in the list, so it is first drawn once the
  // first check has ended; a later check shows the last answer meanwhile.
  if (!ready || (status.isLoading && !editing)) return <SettingPlaceholder><PendingRegion pending shape="settingRows" /></SettingPlaceholder>;
  return <>
    {readFailure}
    <EnvironmentFileProblems file={environmentFile} />
    <AiFields disabled={!actions.edit} environmentFile={environmentFile?.path} status={status.data} />
  </>;
}

function AiFields({ disabled, environmentFile, status }: {
  disabled: boolean; environmentFile: string | undefined; status: ReturnType<typeof useAgentStatus>["data"];
}) {
  const { t } = useTranslation("panels");
  const { control } = useFormContext<ConfigDraft>();
  const draft = useWatch({ control }) as ConfigDraft;
  const { errors } = useFormState({ control });
  const { agentRefusals, clearAgentRefusals } = useServerDraft();
  const settings = useServerSettings().data;
  const root = useWorkspaceInfo(info => info.root);
  const queryClient = useQueryClient();
  const [refresh, setRefresh] = useState({ busy: false, failed: false });
  const refreshLists = async () => {
    setRefresh({ busy: true, failed: false });
    try {
      const choices = await api.runWithin(commandRoute('config/refresh-models'), serverAgentChoicesSchema, {}, 15_000);
      queryClient.setQueryData<ServerSettings>(resources.serverSettings(root).queryKey, current => current && { ...current, ...choices });
      setRefresh({ busy: false, failed: false });
    } catch {
      setRefresh({ busy: false, failed: true });
    }
  };
  const agentIssues = draft.agents.ok ? [...validateAgentsDraft(draft.agents.value), ...agentRefusals] : draft.agents.issues;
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
    <Controller name="agents" control={control} render={({ field }) => field.value.ok
      ? <AgentObservationsProvider value={status && !status.error ? status : undefined}>
        <AgentSettings ref={field.ref} draft={field.value.value} issues={agentIssues} disabled={disabled} environmentFile={environmentFile} reportedContext={settings?.reportedContext} modelLists={settings?.modelLists} savedAgents={settings?.agents}
          root={root} refresh={{ ...refresh, refresh: () => void refreshLists() }}
          onChange={value => {
            clearAgentRefusals();
            field.onChange({ ok: true, value });
          }} /></AgentObservationsProvider>
      : <FieldError ref={field.ref} tabIndex={-1}>{agentIssues.map(issue => agentDraftIssueText(issue, t)).join('\n')}</FieldError>} />
    {errors.agents && agentIssues.length === 0 && <FieldError data-agents-refused tabIndex={-1}>
      {errors.agents.type === 'server' && errors.agents.message ? errors.agents.message : t('agentSettings.errors.invalidValue')}</FieldError>}
  </div>;
}

type LimitName = (typeof LIMIT_KEYS)[number];
const LIMIT_GROUPS = ["requests", "coordinator", "compaction", "attachments"] as const;
/** The group each run limit stands under. */
const LIMIT_GROUP: Record<LimitName, (typeof LIMIT_GROUPS)[number]> = {
  parallel: "requests", depth: "requests", children_per_run: "requests",
  coordinator_run_minutes: "coordinator", coordinator_command_seconds: "coordinator",
  context_compaction_tokens: "compaction", context_compaction_percent: "compaction",
  context_compaction_floor_tokens: "compaction", context_compaction_floor_percent: "compaction",
  attachment_mib: "attachments", coordinator_attachment_days: "attachments",
};

/** General's Advanced options, for whoever runs the server: the draft's run limits and the YAML a save writes. */
export function AdvancedServerOptions() {
  const { t } = useTranslation("panels");
  const { ready, readFailure } = useServerDraft();
  return <SettingSection id="server-advanced" title={t("settings.server.advanced")} note={t("settings.server.effect")}>
    {readFailure && <div className="row-inset py-2">{readFailure}</div>}
    {ready ? <><LimitFields /><ServerYamlExample /></>
      : <SettingPlaceholder><PendingRegion pending={!readFailure} shape="settingRows" /></SettingPlaceholder>}
  </SettingSection>;
}

function LimitFields() {
  const { t } = useTranslation("panels");
  const { actions } = useServerDraft();
  // A fieldset holds the fields still without dropping their values from the draft, as the Agents tab's do.
  return <fieldset disabled={!actions.edit} className="row-lines m-0 flex min-w-0 flex-col border-0 p-0">
    {LIMIT_GROUPS.map(group => <Fragment key={group}>
      <SettingGroupLabel>{t(`settings.server.limitGroup.${group}`)}</SettingGroupLabel>
      {LIMIT_KEYS.filter(name => LIMIT_GROUP[name] === group).map(name => <LimitRow key={name} name={name} />)}
    </Fragment>)}
  </fieldset>;
}

function LimitRow({ name }: { name: LimitName }) {
  const { t } = useTranslation("panels");
  const { register } = useFormContext<ConfigDraft>();
  const { errors } = useFormState<ConfigDraft>();
  const { commandTimeoutUnavailable } = useServerDraft();
  const id = `limit-${name}`;
  const issue = errors.limits?.[name];
  const unavailable = commandTimeoutUnavailable && name === 'coordinator_command_seconds';
  const max = (LIMIT_MAXIMUM as Partial<Record<LimitName, number>>)[name] ?? null;
  const range = { min: LIMIT_MINIMUM[name], max, value: DEFAULT_LIMITS[name] };
  return <SettingRow id={id} label={t(`settings.server.limit.${name}`)}
    hint={t(unavailable ? "settings.server.commandSecondsUnavailable" : name === "coordinator_command_seconds" ? "settings.server.commandSecondsHint" : name === "attachment_mib" ? "settings.server.attachmentHint"
      : "settings.server.defaultHint", range)}
    error={issue ? range.max === null ? t("settings.server.problem.minimum", { value: range.min })
      : t("settings.server.problem.range", range) : undefined}>
    <Input id={id} type="number" inputMode="numeric" aria-invalid={!!issue} className="w-44 text-right tabular-nums @max-[32rem]/setting-list:w-24"
      {...register(`limits.${name}`, { valueAsNumber: true })} disabled={unavailable} />
  </SettingRow>;
}

function ServerYamlExample() {
  const { t } = useTranslation('panels');
  const draft = useWatch<ConfigDraft>() as ConfigDraft;
  const [open, setOpen] = useState(false);
  const agents = open ? serverAgentsYaml(draft) : undefined;
  return <SettingDisclosure open={open} onOpenChange={setOpen} swap="" summary={t('settings.server.yamlExample')}>
    {agents && <div className="row-inset">{agents.ok ? <YamlTab yaml={`${configYaml(draft)}${agents.value}`} /> : <FieldError>{t('agentSettings.errors.invalidValue')}</FieldError>}</div>}
  </SettingDisclosure>;
}

/** The rows of this server's folder and environment file: looked up, not set. */
export function ServerFolderLines() {
  const { environmentFile } = useServerDraft();
  return <><WorkspaceFolderLine /><EnvironmentFileLine read={environmentFile} /></>;
}
