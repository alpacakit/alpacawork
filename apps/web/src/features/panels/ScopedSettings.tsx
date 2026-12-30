import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { SCOPED_PUSH_KEYS, scopedSettingDefaults, type ScopedSettingChanges, type ScopedSettingKey, type ScopedSettingValue,
  type ScopedSettingsResult } from "@alpacawork/contract";
import { ChangeReasonDialog } from "@/components/settings/ChangeReasonDialog";
import { SETTING_FIELD } from "@/components/settings/SettingControl";
import { SettingOrigin, useAboveWords } from "@/components/settings/SettingOrigin";
import { SettingPlaceholder } from "@/components/settings/SettingPlaceholder";
import { SettingReadFailure } from "@/components/settings/SettingReadFailure";
import { SettingRow } from "@/components/settings/SettingRow";
import { SettingSection } from "@/components/settings/SettingSection";
import { Button } from "@/components/ui/button";
import { Input, toolbarField } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useWriteDisabled } from "@/data/queries";
import { SCOPED_LIMIT_KEYS, readScopedLimit, useSaveScopedSettings, useScopedSettings, type ScopedLimitKey } from "@/data/scoped-settings";
import type { WorkspaceInfo } from "@/data/types";
import { problemText } from "@/features/forms/problem-text";
import { cn } from "@/lib/utils";
import type { ScopedDraft } from "./settings-draft";

type Projects = WorkspaceInfo["projects"];
type Resolved = ScopedSettingsResult["settings"];
const PUSH_LABEL = {
  "push.review": "settings.personal.pushReview", "push.question": "settings.personal.pushQuestion",
  "push.followup": "settings.personal.pushFollowup", "push.done": "settings.personal.pushDone",
  "push.stopped": "settings.personal.pushStopped",
} as const;
const APPROVAL = "automations.edit_approval";
/** The name of a limit's key in the words' table (`settings.scoped.*.<name>`). */
const limitName = (key: ScopedLimitKey) => key.slice("limits.".length);
/** The field of a setting in a project's settings, for the eye to be taken to it. */
export const scopedFieldId = (key: ScopedSettingKey) => `project-${key.replaceAll(".", "-")}`;
/** A setting's name as its row says it. */
export function useScopedSettingName() {
  const { t } = useTranslation(["panels", "automations"]);
  return (key: ScopedSettingKey) => key === APPROVAL ? t("automations:approval.projectLabel")
    : key in PUSH_LABEL ? t(`panels:${PUSH_LABEL[key as keyof typeof PUSH_LABEL]}`)
    : t(`panels:settings.scoped.limit.${limitName(key as ScopedLimitKey)}`);
}

/** A limit that cannot be saved as typed. */
const REFUSED = "aria-invalid:bg-error-wash";

/** A value as words name it ("30 min"). */
function useShownValue() {
  const { t } = useTranslation(["panels", "automations"]);
  return (key: ScopedSettingKey, value: ScopedSettingValue) => {
    if (typeof value === "boolean") return t(value ? "panels:settings.scoped.on" : "panels:settings.scoped.off");
    if (typeof value === "string") return t(`automations:approval.${value}`);
    if (key === "limits.automatic_per_placement") return t("panels:settings.scoped.shown.automatic_per_placement", { count: value });
    return value === 0 ? t("panels:settings.scoped.shown.unlimited") : t("panels:settings.scoped.shown.run_minutes", { value });
  };
}
/** `saved`: what the draft is saved over, so a row says a reset waits for a save exactly when there is one to make. */
type ProjectRows = { resolved: Resolved; projects: Projects; draft: ScopedDraft; saved: ScopedDraft; onChange: (next: ScopedDraft) => void };

/**
 * One setting of a project, read and written the same way whatever its control. `value` is the one in effect as the
 * control takes it. `write` keeps a value as the project's own, also one equal to the value above; null follows the scope above.
 */
function useProjectSetting(settingKey: ScopedSettingKey, { resolved, projects, draft, saved: savedDraft, onChange }: ProjectRows) {
  const name = useScopedSettingName()(settingKey), shown = useShownValue(), aboveWords = useAboveWords();
  const id = scopedFieldId(settingKey), own = draft[settingKey], setting = resolved[settingKey];
  const above = setting?.inherited?.value ?? scopedSettingDefaults[settingKey];
  const source = setting?.inherited?.source;
  const project = source && source.kind !== "global" ? projects.find(({ id }) => id === source.project)?.title ?? source.project : null;
  const saved = savedDraft[settingKey];
  const write = (next: ScopedDraft[ScopedSettingKey]) => onChange({ ...draft, [settingKey]: next });
  const words = (same: boolean) => aboveWords(project, shown(settingKey, above), same), over = [words(false), words(true)];
  const line = { id: `${id}-origin`, focusId: id };
  const origin = own !== null ? <SettingOrigin {...line} kind="own" name={name} above={words(String(own) === String(above))} over={over} onReset={() => write(null)} />
    : saved !== null ? <SettingOrigin {...line} kind="reset" undoKey={id} over={over} onUndo={() => write(saved)} />
    : project !== null ? <SettingOrigin id={line.id} kind="inherited" project={project} over={over} /> : null;
  return { id, name, own, value: String(own ?? above), write, origin, described: origin ? line.id : undefined };
}

/** One setting of a project as a select of its values, on the one in effect. */
function ScopedChoiceRow({ settingKey, hint, choices, ...rows }: ProjectRows & {
  settingKey: Exclude<ScopedSettingKey, ScopedLimitKey>; hint?: string; choices: readonly (readonly [string, string])[];
}) {
  const { id, name, own, value, write, origin, described } = useProjectSetting(settingKey, rows);
  return <SettingRow id={id} label={name} hint={hint} origin={origin} layout="drop">
    {/* A select always matches :read-only, which dims a field's text; the value reads as strongly as the limits' numbers. */}
    <NativeSelect id={id} variant="field" className={cn(SETTING_FIELD, "read-only:text-ink")} aria-describedby={described}
      data-scoped-setting={settingKey} data-scoped-own={own !== null || undefined} value={value}
      onChange={({ target }) => write(typeof scopedSettingDefaults[settingKey] === "boolean" ? target.value === "true" : target.value as ScopedDraft[typeof settingKey])}>
      {choices.map(([choice, label]) => <option key={choice} value={choice}>{label}</option>)}
    </NativeSelect>
  </SettingRow>;
}

/** A limit of a project: a box with its unit in it, on the number in effect. Left empty, it follows the scope above. */
function ScopedLimitRow({ settingKey, ...rows }: ProjectRows & { settingKey: ScopedLimitKey }) {
  const { t } = useTranslation("panels");
  const { id, name, own, value, write, origin, described } = useProjectSetting(settingKey, rows);
  // Emptied to type another number: the one above comes into the box only once it is left.
  const [emptied, setEmptied] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const key = limitName(settingKey), minutes = settingKey === "limits.run_minutes";
  const unreadable = own !== null && readScopedLimit(settingKey, String(own)) === null;
  return <SettingRow id={id} label={name} hint={t(`settings.scoped.hint.${key}`)} origin={origin} layout="drop"
    error={unreadable ? t(`settings.scoped.problem.${key}`) : undefined}>
    {/* A press anywhere in the box starts on the whole number, so what is typed replaces it. */}
    <div className={cn(toolbarField, SETTING_FIELD, "flex cursor-text items-center gap-2 px-3", unreadable && "border-warn bg-error-wash")}
      onMouseDown={(event) => {
        const input = box.current!;
        if (document.activeElement === input && event.target === input) return;
        event.preventDefault();
        input.focus();
      }}>
      <Input ref={box} id={id} type="number" min={0} step={minutes ? "any" : 1} inputMode={minutes ? "decimal" : "numeric"}
        aria-invalid={unreadable} aria-describedby={described} data-scoped-setting={settingKey} data-scoped-own={own !== null || undefined}
        className="min-h-0 flex-1 border-0 bg-transparent p-0 text-right tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none" value={emptied ? "" : value}
        onChange={({ target }) => {
          // Text that is no number reads as empty too; it stays to be put right.
          const empty = target.value === "" && !target.validity.badInput;
          setEmptied(empty);
          write(empty ? null : target.value);
        }}
        onFocus={({ target }) => target.select()} onBlur={() => setEmptied(false)} />
      <span aria-hidden className="pointer-events-none flex-none text-sm text-soft">{minutes ? t("settings.scoped.unit.run_minutes")
        : t("settings.scoped.unit.automatic_per_placement", { count: Number(value) })}</span>
    </div>
  </SettingRow>;
}

/** A project's Notifications: what its tasks tell the person of, each as the workspace decides or as it decides. */
export function ProjectNotificationRows(props: ProjectRows) {
  const { t } = useTranslation("panels");
  const choices = [["true", t("settings.scoped.on")], ["false", t("settings.scoped.off")]] as const;
  return <SettingSection id="project-notification-events" title={t("settings.personal.pushEvents")}>
    {SCOPED_PUSH_KEYS.map((key) => <ScopedChoiceRow key={key} settingKey={key} choices={choices} {...props} />)}
  </SettingSection>;
}

/**
 * A project's Behavior: whether a new version of an automation waits for the person, then the limits of its Runs.
 * `toFix` is the field to take the eye to; `onFixShown` says it was.
 */
export function ProjectBehaviorRows({ toFix, onFixShown, ...props }: ProjectRows & { toFix: string | null; onFixShown: () => void }) {
  const { t } = useTranslation(["panels", "automations"]);
  useEffect(() => {
    if (!toFix) return;
    document.getElementById(toFix)?.focus();
    onFixShown();
  }, [toFix]);
  return <>
    <SettingSection id="project-behavior-automation" title={t("panels:settings.scoped.automation")}>
      <ScopedChoiceRow settingKey={APPROVAL} hint={t("automations:approval.projectHint")}
        choices={[["manual", t("automations:approval.manual")], ["auto", t("automations:approval.auto")]]} {...props} />
    </SettingSection>
    <SettingSection id="project-behavior-runs" title={t("panels:settings.scoped.runs")}>
      {SCOPED_LIMIT_KEYS.map((key) => <ScopedLimitRow key={key} settingKey={key} {...props} />)}
    </SettingSection>
  </>;
}

/**
 * The workspace's own values, each saved as it is changed, against the revision last read. One save runs at a time:
 * the rows wait for it, so the next is sent with the revision it answered. No line comes under a row while it is saved:
 * it would move everything below.
 */
function useWorkspaceScoped() {
  const query = useScopedSettings(null);
  const send = useSaveScopedSettings();
  const denied = useWriteDisabled();
  const save = useMutation({
    mutationFn: ({ values, reason }: { values: ScopedSettingChanges; reason?: string }) =>
      send({ project: null, expectedRevision: query.data!.revision, values, reason }, crypto.randomUUID()),
    // Refused for a change made elsewhere: what is shown is read again.
    onError: () => void query.refetch(),
  });
  /** The value in effect, or the one being saved while its save runs. */
  const shown = <Key extends ScopedSettingKey>(key: Key) => {
    const sending = save.isPending ? save.variables.values[key] : undefined;
    return (sending ?? query.data?.settings[key]?.effective ?? scopedSettingDefaults[key]) as (typeof scopedSettingDefaults)[Key];
  };
  return { query, save, shown, denied, locked: denied || save.isPending || !query.data };
}
type WorkspaceScoped = ReturnType<typeof useWorkspaceScoped>;

function ScopedReadState({ scoped, rows }: { scoped: WorkspaceScoped; rows: number }) {
  const { t } = useTranslation("panels");
  if (scoped.query.isError && !scoped.query.data)
    return <SettingReadFailure what={t("settings.scoped.readFailed")} error={scoped.query.error} retry={() => void scoped.query.refetch()} />;
  return <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={rows} /></SettingPlaceholder>;
}

/** Settings' Notifications: what every project's tasks tell the person of, unless the project decides otherwise. */
export function WorkspacePushRows() {
  const { t } = useTranslation("panels");
  const scoped = useWorkspaceScoped();
  if (!scoped.query.data) return <ScopedReadState scoped={scoped} rows={SCOPED_PUSH_KEYS.length} />;
  return <>{SCOPED_PUSH_KEYS.map((key) => {
    const id = `setting-${key.replace(".", "-")}`, label = t(PUSH_LABEL[key]);
    return <SettingRow key={key} id={id} label={label}>
      <Switch id={id} aria-label={label} checked={scoped.shown(key)} disabled={scoped.locked}
        onCheckedChange={(value) => scoped.save.mutate({ values: { [key]: value } })} />
    </SettingRow>;
  })}</>;
}

/**
 * Settings' General, Behavior: the three settings a project can decide in place of these. Each is saved as it is
 * changed: the switch once its change is confirmed with a reason, a number as its box is left or Enter is pressed.
 */
export function WorkspaceBehaviorRows() {
  const scoped = useWorkspaceScoped();
  if (!scoped.query.data) return <ScopedReadState scoped={scoped} rows={3} />;
  return <>
    <WorkspaceApprovalRow scoped={scoped} />
    {SCOPED_LIMIT_KEYS.map((key) => <WorkspaceLimitRow key={key} settingKey={key} scoped={scoped} />)}
  </>;
}

/** Whether a new version of an automation waits for the person, for every project; a change asks for its reason. */
function WorkspaceApprovalRow({ scoped }: { scoped: WorkspaceScoped }) {
  const { t } = useTranslation(["panels", "automations"]);
  const { save } = scoped;
  const [pending, setPending] = useState<"manual" | "auto" | null>(null);
  const current = scoped.query.data?.settings[APPROVAL]?.effective ?? scopedSettingDefaults[APPROVAL];
  const label = t("automations:approval.globalLabel");
  return <SettingRow id="setting-automation-edit-approval" label={label} hint={t("automations:approval.globalHint")}>
    <span data-global-automation-approval={current}>
      <Switch id="setting-automation-edit-approval" aria-label={label} checked={current === "manual"} disabled={scoped.locked}
        onCheckedChange={(on) => {
          const next = on ? "manual" : "auto";
          if (next === current) return;
          save.reset();
          setPending(next);
        }} />
    </span>
    {pending && <ChangeReasonDialog
      title={t("automations:approval.globalDialogTitle")}
      description={<p className="m-0 text-sm text-muted">{t(`automations:approval.${current}`)} → {t(`automations:approval.${pending}`)}</p>}
      confirmLabel={t("automations:approval.dialogConfirm")} cancelLabel={t("automations:cancel")}
      pending={save.isPending} error={save.isError ? problemText(save.error) : undefined}
      dialogData={{ "data-global-automation-approval-confirm": pending }}
      confirmData={{ "data-global-automation-approval-confirm-yes": "" }}
      onCancel={() => { save.reset(); setPending(null); }}
      onConfirm={(reason) => save.mutate({ values: { [APPROVAL]: pending }, reason }, { onSuccess: () => setPending(null) })} />}
  </SettingRow>;
}

/**
 * A limit for every project. The box shows the saved value until it is typed in; what is typed stays until it is
 * saved, also when the save is refused, and the row says why it is not saved. What is typed replaces the value it was
 * typed over (`over`): once that value is changed elsewhere nothing is sent until the person reads the new one.
 */
function WorkspaceLimitRow({ settingKey, scoped }: { settingKey: ScopedLimitKey; scoped: WorkspaceScoped }) {
  const { t } = useTranslation("panels");
  const name = useScopedSettingName(), shown = useShownValue();
  const { save } = scoped;
  const saved = scoped.query.data?.settings[settingKey]?.effective ?? scopedSettingDefaults[settingKey];
  const key = limitName(settingKey), id = `setting-${key.replaceAll("_", "-")}`;
  const box = useRef<HTMLInputElement>(null);
  const [edit, setEdit] = useState<{ text: string; over: number } | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const mine = save.variables !== undefined && settingKey in save.variables.values;
  // Its own save answers the new value before the edit ends: that is no change made elsewhere.
  const moved = edit !== null && edit.over !== saved && !save.isPending;
  const commit = () => {
    if (edit === null || moved || save.isPending) return;
    const value = readScopedLimit(settingKey, edit.text);
    setUnreadable(value === null);
    if (value === null) return;
    if (value === saved) setEdit(null);
    else save.mutate({ values: { [settingKey]: value } }, { onSuccess: () => setEdit(null) });
  };
  const readLatest = () => { setEdit(null); setUnreadable(false); box.current?.focus(); };
  const problem = moved ? t("settings.scoped.changedElsewhere", { value: shown(settingKey, saved) })
    : unreadable ? t(`settings.scoped.problem.${key}`) : edit !== null && mine && save.isError ? problemText(save.error) : null;
  return <SettingRow id={id} label={name(settingKey)}
    hint={t(`settings.scoped.workspaceHint.${key}`, { value: scopedSettingDefaults[settingKey] })}
    error={problem ? <>
      {t("settings.scoped.notSaved", { problem })}
      {moved && <Button variant="ref" className="ms-2 text-error decoration-current" onClick={readLatest}>{t("settings.server.reload")}</Button>}
    </> : undefined}>
    {/* Read-only, not disabled, while a save runs: the box keeps the focus Enter was pressed in. */}
    <Input ref={box} id={id} type="number" min={0} step={settingKey === "limits.run_minutes" ? "any" : 1}
      inputMode={settingKey === "limits.run_minutes" ? "decimal" : "numeric"} aria-invalid={problem !== null}
      disabled={scoped.denied} readOnly={save.isPending}
      className={cn("w-24 text-right tabular-nums", REFUSED)} value={edit?.text ?? String(saved)} data-workspace-limit={settingKey}
      onChange={(event) => {
        const text = event.target.value;
        setEdit((was) => ({ text, over: was?.over ?? saved }));
        if (readScopedLimit(settingKey, text) !== null) setUnreadable(false);
      }}
      onBlur={commit} onKeyDown={(event) => { if (event.key === "Enter") commit(); }} />
  </SettingRow>;
}
