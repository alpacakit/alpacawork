import { GLOBAL_POLICY, isCommitRef, modelRuleKeySchema, modelRuleOrderSchema, modelRuleRowSchema, modelRuleTrialSchema } from "@alpacawork/contract";
import type { ChangeGroup, ChangeHistoryKind, HistoryEntry, HistoryMaker, HistoryRestorePlan, HistoryUndoState, HistoryValue, ModelRuleKey } from "@alpacawork/contract";
import { automationBundleSchema } from "@alpacawork/contract/automation-program";
import { i18n } from "@alpacawork/i18n";
import type { TFunction } from "i18next";
import { z } from "zod";
import type { IconName } from "@/components/ui/icon";
import { capitalized, dayHeading } from "@/domain/day-clock";
import { calendarDayOffset, formatCalendarDate, formatClock } from "@/domain/time";
import { factsSchema } from "@/features/automations/shape";
import { limitItems, whenNotes, whenText } from "@/features/automations/words";
import { buildFilesPatch, type FilesPatchSummary } from "@/features/reader/diff/text-diff";
import { changesTogether, followsFiles, gitForm, gitRefId, type HistoryLine } from "./grouping";
import { dayFilterBounds, historyScopeLabel, isDayPreset, localDayKey, type ChangeHistoryPlace } from "./place";

export const KIND_ICON: Record<ChangeHistoryKind, IconName> = {
  check: "checks", automation: "automation", "automation-approval": "lock", policy: "compass", "model-rule": "cube",
  skill: "book", file: "file", git: "changes",
};

export function kindLabel(t: TFunction<"changes">, kind: ChangeHistoryKind): string {
  return t(`kind.${kind}`);
}

/** Where a model rule applies, in the same words the model settings use. */
export function modelRuleTargetLabel(
  t: TFunction<"changes">,
  key: ModelRuleKey,
  projects: ReadonlyMap<string, string>,
  title: string,
): string {
  const project = key.project ? projects.get(key.project) ?? key.project : t("panels:models.global");
  // With a work row, the recorded title already names it and what the rule narrows to; the key holds only its ID.
  if (key.kind === "row" || key.work !== null) return [project, title].join(" › ");
  const row = t(key.coordinator ? "panels:models.coordinator" : "panels:models.default");
  const target = key.target
    ? key.target.kind === "folder"
      ? `${t("panels:models.folder")} · ${key.target.folder}`
      : [key.target.check, key.target.folder].filter(Boolean).join(" · ")
    : null;
  return [project, row, target].filter(Boolean).join(" › ");
}

/** What an entry is about where its kind stands beside the name ("alpacawork", "Policy updated"); alone it is `historyEntryTitle`. */
export function historyEntryName(entry: NamedEntry, t: TFunction<"changes">, projects: ReadonlyMap<string, string>): string {
  if (entry.target.kind === "policy") return entry.target.id === GLOBAL_POLICY ? t("line.globalPolicy") : entry.title;
  if (entry.target.kind === "model-rule") return modelRuleName(entry, t);
  return historyEntryTitle(entry, t, projects);
}

type NamedEntry = Pick<HistoryEntry, "target" | "project" | "title" | "taskTitle">;

function modelRuleName({ target, title }: NamedEntry, t: TFunction<"changes">): string {
  const key = modelRuleKeySchema.parse(JSON.parse(target.id));
  return key.kind === "row" || key.work !== null ? title : t(key.coordinator ? "panels:models.coordinator" : "panels:models.default");
}

/** The name of what an entry is about, standing alone: it says its kind where the name by itself would be taken for another thing. */
export function historyEntryTitle(
  entry: NamedEntry,
  t: TFunction<"changes">,
  projects: ReadonlyMap<string, string>,
): string {
  // A bare SHA does not say it is one.
  if (entry.target.kind === "git") return entry.taskTitle ?? (isCommitRef(entry.target.id) ? t("git.commit", { id: entry.title }) : entry.title);
  if (entry.target.kind === "policy") return entry.target.id === GLOBAL_POLICY ? t("panels:settings.policy.global") : t("line.policyOf", { name: entry.title });
  if (entry.target.kind === "model-rule") {
    const key = modelRuleKeySchema.parse(JSON.parse(entry.target.id)), name = modelRuleName(entry, t);
    return key.kind === "row" ? name : t("line.modelOf", { name });
  }
  if (entry.target.kind === "automation-approval") {
    if (entry.target.id === "global" || entry.project === null) return t("scope.global");
    return projects.get(entry.project) ?? entry.title;
  }
  return entry.title;
}

/** How many references there are of each form. `named`: a lone pull request goes by its name, as a bare SHA says nothing here. */
export function gitRefsLabel(t: TFunction<"changes">, refs: readonly HistoryEntry[], named = true): string {
  const pulls = refs.filter((ref) => gitForm(ref) === "pull");
  const commits = refs.filter((ref) => gitForm(ref) === "commit");
  return [
    refs.some((ref) => gitForm(ref) === "uncommitted") && t("action.uncommitted"),
    named && pulls.length === 1 ? gitRefId(pulls[0]!) : pulls.length > 0 && t("git.pulls", { count: pulls.length }),
    commits.length > 0 && t("git.commits", { count: commits.length }),
  ].filter(Boolean).join(" · ");
}

/** What became of a reference. A commit is new work however it came to be recorded. */
const gitDone = (ref: HistoryEntry) => gitForm(ref) === "commit" ? "committed"
  : (["created", "merged", "uncommitted"] as const).find((done) => done === ref.action) ?? "referenced";

/**
 * What a Git line says beside its name, as a setting's does. Named by its task, it tells of its foremost reference and
 * those the same became of ("2 PRs merged"); named by that reference, of it alone ("PR merged"). `beside`: the others.
 */
function gitDeed(t: TFunction<"changes">, { entry, refs }: Pick<HistoryLine, "entry" | "refs">): Pick<LineEffect, "did" | "from"> & { beside: string } {
  const form = gitForm(entry), done = gitDone(entry);
  const told = entry.taskTitle ? refs.filter((ref) => gitForm(ref) === form && gitDone(ref) === done) : [entry];
  const thing = told.length > 1 ? gitRefsLabel(t, told) : form === "pull" && (entry.taskTitle || entry.git?.titled) ? gitRefId(entry) : t(`git.thing.${form === "pull" ? "pull" : "commit"}`);
  const rest = refs.filter((ref) => !told.includes(ref));
  return {
    did: t(`git.did.${done}`, { thing }), from: done === "created" ? done : "changed",
    beside: rest.length > 0 ? t("git.besides", { refs: gitRefsLabel(t, rest) }) : "",
  };
}

/** The references a Git line's title does not name. Without a task's name the title is the first reference. */
export function refsBesideTitle({ entry, refs }: Pick<HistoryLine, "entry" | "refs">): readonly HistoryEntry[] {
  return entry.taskTitle ? refs : refs.slice(1);
}

/** One thing done to what a line is about, and who did it. */
type Deed = { action: HistoryEntry["action"]; maker: HistoryMaker };

/**
 * All that was done to a line's thing, newest first. A row that follows files is one entry for all who changed them that
 * day: its action is what the day came to, which the first of them did where it is new, and the last where it is not.
 */
const lineDeeds = (entries: readonly HistoryEntry[]): Deed[] => entries.flatMap((entry): Deed[] => [
  { action: entry.action, maker: entry.action === "created" ? entry.writers[0] ?? entry : entry },
  ...entry.writers.map((maker) => ({ action: "updated" as const, maker })),
]);

/** What a line's changes came to: whether the thing came, went or changed, and who did that. */
export type LineEffect = {
  /** The kind of thing and what became of it, read on from its name ("alpacawork", "Skill updated"). */
  did: string;
  /** What became of a setting, by itself; not given for Git work. */
  state?: string;
  /** What `state` says, as the record names it. */
  deed?: HistoryEntry["action"];
  /** What else a Git line stands for: its other references, and how many files. */
  beside?: string;
  tone: "added" | "removed" | "changed" | "plain";
  /** Of several who did it, an automation, as its changes come unasked. */
  by: HistoryMaker;
  /** What `by` is said to have done, on the label its name follows. */
  from: "created" | "updated" | "removed" | "changed";
};

/** How many files a line is about; null where its references may repeat one. */
function lineFiles({ entries, refs }: Pick<HistoryLine, "entries" | "refs">): number | null {
  const said = refs.length === 1 ? refs : entries.filter(followsFiles);
  return said.length === 0 || said.some((entry) => entry.files === null) ? null : said.reduce((sum, entry) => sum + entry.files!, 0);
}

export function lineEffect(t: TFunction<"changes">, line: Pick<HistoryLine, "entry" | "refs" | "entries">): LineEffect {
  const { entry, entries } = line;
  if (entry.target.kind === "git") {
    const { beside, ...deed } = gitDeed(t, line), files = lineFiles(line);
    return {
      ...deed, tone: "plain", by: entry,
      beside: [beside, files !== null && t("live.files", { count: files })].filter(Boolean).join(" · "),
    };
  }
  // What a line's day came to: gone at its end, else new if it began that day.
  const deeds = lineDeeds(entries);
  const action = entry.action !== "removed" && deeds.some((deed) => deed.action === "created") ? "created" : entry.action;
  // A deed of one is not said of the others: what several did to it apart comes to a change.
  const apart = action !== "removed" && action !== "created" && deeds.some((deed) => deed.action !== action && !sameMaker(deed.maker, entry));
  const makers = deeds.flatMap((deed) => apart || deed.action === action ? [deed.maker] : []), by = makers.find(({ madeBy }) => madeBy) ?? makers[0]!;
  const deed = apart ? "updated" : action;
  return {
    did: t(`line.what.${deed}`, { thing: thingName(t, entry) }), state: deedState(t, deed), deed, by,
    tone: deed === "removed" ? "removed" : deed === "created" ? "added" : "changed",
    from: deed === "created" || deed === "updated" || deed === "removed" ? deed : "changed",
  };
}

/** Whether a setting is new or was changed, in a word. */
function deedState(t: TFunction<"changes">, deed: HistoryEntry["action"]): string {
  switch (deed) {
    case "created": case "removed": case "restored": case "activated": case "deactivated": return t(`state.${deed}`);
    default: return t("state.updated");
  }
}

/** A value longer than this is read where the change is opened. */
const VALUE_IN_ROW = 40;
/** The versions an automation keeps, told where none of its settings changed with them: the one that runs first. */
const VERSION_FIELDS = ["liveVersion", "savedVersion"] as const satisfies readonly HistoryValue["label"][];

/**
 * What a line's changes to one automation did, where the list says it: its one setting from what to what, or the names of
 * several, and that its code changed with them, which a new saved version tells.
 */
export function changedWords(t: TFunction<"changes">, { entries }: Pick<HistoryLine, "entries">, language: string): string | null {
  const together = changesTogether([...entries].reverse().map(({ changes }) => ({ changes: changes ?? [] })));
  const isVersion = ({ label }: HistoryValue) => (VERSION_FIELDS as readonly string[]).includes(label);
  const told = together.map((change) => ({ change, sides: (["before", "after"] as const).map((side) =>
    isVersion(change) ? change[side] && formatVersionNumber(change[side], t) : resolveDiffValue(change, side, t, language)) }))
    .filter(({ sides: [before, after] }) => before !== after);
  const settings = told.filter(({ change }) => !isVersion(change));
  const only = settings[0] ?? VERSION_FIELDS.flatMap((label) => told.find(({ change }) => change.label === label) ?? [])[0];
  if (!only) return null;
  const [before, after] = only.sides, short = (value: string | null | undefined) => !value || value.length <= VALUE_IN_ROW && !value.includes("\n");
  // One that came or went with the automation, or began to run, is said by what became of it.
  if (isVersion(only.change) && (!before || !after)) return null;
  const words = settings.length <= 1 && short(before) && short(after) ? [t("line.changed", { field: fieldLabel(t, only.change.label), before: before || "—", after: after || "—" })]
    : (settings.length ? settings : [only]).map(({ change }) => fieldLabel(t, change.label));
  if (settings.length && together.some(({ label }) => label === "savedVersion")) words.push(fieldLabel(t, "code"));
  return words.join(t("join"));
}

/** What kind of thing an entry is about, as a line's words name it. */
export const thingName = (t: TFunction<"changes">, { target }: Pick<HistoryEntry, "target">): string =>
  t(`line.thing.${isCheckFolder(target) ? "checkFolder" : target.kind}`);

/** A folder of the check catalog is recorded with its path as the target ID. */
export const isCheckFolder = ({ kind, id }: HistoryEntry["target"]): boolean => kind === "check" && id.startsWith("/");

/**
 * The fields worth reading under an entry's title: a value that only came or only went goes unsaid where the title
 * gives it already. `placed`: the folder stands beside the title too, and goes unsaid with it.
 */
export function valuesBesideTitle(changes: readonly HistoryValue[], { target, title, check }: HistoryEntry, placed: boolean): HistoryValue[] {
  const oneSided = ({ before, after }: HistoryValue) => before === null || after === null;
  const isTitle = (change: HistoryValue) => oneSided(change) && (change.before ?? change.after) === title;
  const placeSaid = placed && (isCheckFolder(target) || !!check?.folder && changes.some(isTitle));
  return changes.filter((change) => !isTitle(change) && !(placeSaid && change.label === "path" && oneSided(change)));
}

/** The projects a change reaches as they stand now, by name: one that is archived or gone is no longer reached. */
export const projectsNow = (ids: readonly string[] | undefined, names: ReadonlyMap<string, string>): string[] =>
  (ids ?? []).flatMap((id) => names.get(id) ?? []);

/** Why a change, or a setting of a restore, cannot be put back from here. */
export const undoBlocked = (t: TFunction<"changes">, state: Exclude<HistoryUndoState, "ready">): string => t(`restore.blocked.${state}`);

export const reasonText = (t: TFunction<"changes">, { source, text }: { source: "user" | "system"; text: string }): string =>
  source === "system" ? t(`detail.systemReasons.${text}`, { defaultValue: t("detail.systemReason") }) : text;

export const groupName = (t: TFunction<"changes">, group: Pick<ChangeGroup, "name"> | undefined): string =>
  group?.name ?? t("group.builtin");
/** What a group's tab and its Overview card are called. */
export const groupTitle = (t: TFunction<"changes">, group: Pick<ChangeGroup, "name"> | undefined): string =>
  t("group.title", { name: groupName(t, group) });

export function actionLabel(t: TFunction<"changes">, action: HistoryEntry["action"]): string {
  return t(`action.${action}`);
}

export function fieldLabel(t: TFunction<"changes">, label: HistoryValue["label"]): string {
  return t(`field.${label}`);
}

export function formatEntryClock(atMs: number): string {
  return formatClock(new Date(atMs).toISOString());
}

/** When an opened change was made, away from the days of the list: today by that word, another day with its weekday. */
export function formatOpenedTime(at: number, now: number, language: string): string {
  const clock = formatEntryClock(at), words = i18n.getFixedT(language, "people");
  return calendarDayOffset(at, now) === 0 ? capitalized(words("clock.today", { clock })) : `${dayHeading(at, now, words, language).date} ${clock}`;
}

export function formatDayHeading(dayKey: string, sampleAtMs: number, language: string, t: TFunction<"changes">, nowMs = Date.now()): string {
  const todayKey = localDayKey(nowMs);
  const yesterdayDate = new Date(nowMs);
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterdayKey = localDayKey(yesterdayDate.getTime());
  const dateText = formatCalendarDate(sampleAtMs, nowMs, language);
  if (dayKey === todayKey) return t("day.todayWithDate", { date: dateText });
  if (dayKey === yesterdayKey) return t("day.yesterdayWithDate", { date: dateText });
  return dateText;
}

/** What a part of the change history is of, short enough for a tab: the item, else the day. */
export function historyPartName(t: TFunction<"changes">, language: string, place: ChangeHistoryPlace): string | undefined {
  const { target, day } = place;
  if (target) return historyScopeLabel(place, t) ?? undefined;
  if (!day) return undefined;
  if (isDayPreset(day)) return t(`filters.dayPreset.${day}`);
  return formatCalendarDate(dayFilterBounds(day).from!, Date.now(), language);
}

export function formatVersionNumber(version: string, t: TFunction<"changes">): string {
  return /^\d+$/.test(version) ? t("automations:code.versionNumber", { number: version }) : version;
}

const triggerSchema = z.object({
  // A signal has nothing to narrow it by.
  when: factsSchema.shape.when.extend({ on: z.array(factsSchema.shape.when.shape.on.element
    .extend({ where: z.record(z.string(), z.unknown()).nullable().transform((where) => where ?? {}) })) }),
  timezone: z.string(),
});
const aiListSchema = z.array(factsSchema.shape.ai.element.pick({ agent: true, model: true, effort: true }));

/** An agent with its settings: the model and effort read as they are, others keep their name, and unset ones are left out. */
function agentText(agent: string, values?: Record<string, string | number | boolean | null>): string {
  const settings = Object.entries(values ?? {})
    .filter(([, selected]) => selected !== null)
    .map(([key, selected]) => (key === "model" || key === "effort" ? String(selected) : `${key}=${selected}`));
  return [agent, ...settings].join(" · ");
}

/** Words the settings an automation's code declares, one per line. An AI keeps its agent, so swapping only that shows. */
function automationValue(label: "trigger" | "limits" | "ai" | "coordinator", raw: string, language: string): string {
  const t = i18n.getFixedT(language, "automations");
  if (label === "coordinator") return t("band.coordinatorNote");
  const value: unknown = JSON.parse(raw);
  if (label === "trigger") {
    const trigger = triggerSchema.safeParse(value);
    return trigger.success
      ? [whenText(t, trigger.data.when, trigger.data.timezone), ...whenNotes(t, trigger.data.when)].join("\n") : raw;
  }
  if (label === "limits") {
    const limits = factsSchema.shape.limits.safeParse(value);
    return limits.success
      ? limitItems(t, { limits: limits.data }).map((item) => `${item.label}: ${item.value}`).join("\n") : raw;
  }
  const ai = aiListSchema.safeParse(value);
  return ai.success ? ai.data.map(({ agent, model, effort }) => agentText(agent, { model, effort })).join("\n") : raw;
}

function modelSettingsValue(
  label: "modelOrder" | "modelRow" | "modelTrial",
  raw: string,
  t: TFunction<"changes">,
): string | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return raw;
  }

  const lines: string[] = [];
  const add = (name: string, entries: string[]) => {
    if (entries.length) lines.push(name, ...entries.map((entry) => `  ${entry}`));
  };

  if (label === "modelTrial") {
    const trial = modelRuleTrialSchema.safeParse(value);
    return trial.success ? agentText(trial.data.reviewer.agent, trial.data.reviewer.values) : raw;
  }
  if (label === "modelOrder") {
    const order = modelRuleOrderSchema.safeParse(value);
    if (!order.success) return raw;
    if (order.data.cleared) lines.push(t("panels:models.cleared"));
    order.data.prefix.forEach((item, index) => lines.push(
      item === "stop" ? t("panels:models.fixed") : `${index + 1}. ${agentText(item.agent, item.values)}`,
    ));
    add(t("panels:models.prefer"), order.data.preferTo);
  } else {
    const row = modelRuleRowSchema.safeParse(value);
    if (!row.success) return raw;
    lines.push(row.data.name);
    if (row.data.description) lines.push(row.data.description);
    if (row.data.deleted) lines.push(t("action.removed"));

  }
  return lines.join("\n") || null;
}

/**
 * Formats one side of a history value for diffing, returning `null` when that side has no value (so diff renderers can
 * present pure additions or removals cleanly without treating inherited settings like `editApproval=null` as empty).
 */
export function resolveDiffValue(
  change: HistoryValue,
  side: "before" | "after",
  t: TFunction<"changes">,
  language: string,
): string | null {
  const value = change[side];
  if (change.label === "editApproval") {
    if (value === "manual" || value === "auto") return t(`automations:approval.${value}`);
    if (value === null || value === "") return t("automations:approval.inherit");
  }
  if (value === null || value === "") return null;
  if (change.label === "how" && (value === "review" || value === "self" || value === "test")) {
    return t(`reader:turns.checklist.how.${value}`);
  }
  if (change.label === "modelOrder" || change.label === "modelRow" || change.label === "modelTrial") {
    return modelSettingsValue(change.label, value, t);
  }
  if (change.label === "modelState" && (value === "normal" || value === "temporary" || value === "trial")) {
    return t(`panels:models.${value}`);
  }
  if (change.label === "trigger" || change.label === "limits" || change.label === "ai" || change.label === "coordinator") {
    return automationValue(change.label, value, language);
  }
  if (change.label === "savedVersion" || change.label === "liveVersion") {
    const versionText = formatVersionNumber(value, t);
    const savedAt = side === "before" ? change.beforeSavedAt : change.afterSavedAt;
    if (savedAt) {
      const at = `${formatCalendarDate(Date.parse(savedAt), Date.now(), language)} ${formatClock(savedAt)}`;
      return [versionText, at].join(t("join"));
    }
    return versionText;
  }
  if (change.label === "modelExpiry") return `${formatCalendarDate(Date.parse(value), Date.now(), language)} ${formatClock(value)}`;
  const savedAt = side === "before" ? change.beforeSavedAt : change.afterSavedAt;
  if (savedAt) {
    const at = `${formatCalendarDate(Date.parse(savedAt), Date.now(), language)} ${formatClock(savedAt)}`;
    return [formatVersionNumber(value, t), at].join(t("join"));
  }
  return value;
}

/** Settings read from an automation's code. One can be rewritten there without changing what it means. */
const CODE_SETTINGS = new Set<HistoryValue["label"]>(["trigger", "limits", "ai"]);

/** Whether a setting was only rewritten in the code, which the code's own diff shows. */
export const readsTheSame = (change: HistoryValue, t: TFunction<"changes">, language: string): boolean =>
  CODE_SETTINGS.has(change.label) && resolveDiffValue(change, "before", t, language) === resolveDiffValue(change, "after", t, language);

/** The task or the automation whose changes a list shows, which its lines do not name again. */
export type ListedFor = { inTask?: string; inAutomation?: string };

/** Who or what made a change: the automation behind its task, or else the task, or else a person. Where alpacawork did it by itself nobody did, so `why` stands for them. */
export type LineMaker =
  | { by: "automation"; id: string; name: string }
  | { by: "task"; id: string; title: string | null }
  | { by: "app"; id: null; why: string }
  | { by: "actor"; id: string | null };

/** null where the list names it already. */
export function makerOf({ madeBy, task, taskTitle, actor, reason }: HistoryMaker & Partial<Pick<HistoryEntry, "reason">>, { inTask, inAutomation }: ListedFor): LineMaker | null {
  if (task !== null && task === inTask) return null;
  if (madeBy && madeBy.automationId !== inAutomation) return { by: "automation", id: madeBy.automationId, name: madeBy.name };
  // An update replaces the files of alpacawork's own skills as it does its other defaults, and records no reason with them.
  if (task === null && (actor === "system" || actor === "deploy")) return { by: "app", id: null, why: actor === "deploy" ? "builtin_update" : reason?.text ?? "" };
  if (task === null) return { by: "actor", id: actor };
  return { by: "task", id: task, title: taskTitle };
}

export const sameMaker = (a: Pick<HistoryMaker, "actor" | "task">, b: Pick<HistoryMaker, "actor" | "task">) => a.actor === b.actor && a.task === b.task;
const makersIn = (entries: readonly HistoryEntry[]): HistoryMaker[] => entries.flatMap((entry) => [entry, ...entry.writers]);

/** Who changed the entries at one of their times: the entry's own maker where the time is one of them, else the one it names by ID. */
export function makerAt(entries: readonly HistoryEntry[], time: Pick<HistoryMaker, "actor" | "task">): LineMaker {
  const makers = makersIn(entries);
  return makerOf(makers.find((maker) => maker === time) ?? makers.find((maker) => sameMaker(maker, time)) ?? { ...time, taskTitle: null, madeBy: null }, {})!;
}

/** Whether more than one made the entries, so that each time says by whom. */
export const severalMakers = (entries: readonly HistoryEntry[]) => makersIn(entries).some((maker, _, [first]) => !sameMaker(maker, first!));

/**
 * The tasks behind the entries that no maker's name stands for: those of an automation. A name that is a task's own opens
 * it (Maker), so only these need a line of their own.
 */
export function tasksUnnamed(entries: readonly HistoryEntry[]): { id: string; title: string | null }[] {
  const behind = makersIn(entries).filter((maker) => maker.task !== null && makerOf(maker, {})?.by !== "task");
  return [...new Map(behind.map(({ task, taskTitle }) => [task!, { id: task!, title: taskTitle }])).values()];
}

/** Who did what a line says, and who else changed the thing, each once. */
export function lineMakers({ entries }: Pick<HistoryLine, "entries">, by: HistoryMaker, listedFor: ListedFor): { doer: LineMaker | null; others: LineMaker[] } {
  const named = (maker: HistoryMaker) => makerOf(maker, listedFor), key = (maker: LineMaker | null) => maker && `${maker.by} ${maker.id}`;
  const doer = named(by);
  const others = new Map(lineDeeds(entries).flatMap((deed) => {
    const maker = named(deed.maker);
    return maker && key(maker) !== key(doer) ? [[key(maker), maker] as const] : [];
  }));
  // "And one more" follows a name, even one the list gives.
  return { doer: others.size > 0 ? doer ?? makerOf(by, {}) : doer, others: [...others.values()] };
}

/** A person, an AI or alpacawork itself. `as`: named alone, or as the `maker` a label leads to ("Updated by you"). */
export function formatActor(actor: string | null, t: TFunction<"changes">, as: "actor" | "maker" = "actor"): string {
  switch (actor) {
    case null: return t(`${as}.unknown`);
    case "human": return t(`${as}.user`);
    case "user": case "run": case "coordinator": case "automation": return t(`${as}.${actor}`);
    case "deploy": case "system": return t(`actor.${actor}`);
    default: return actor;
  }
}

const codeFiles = (value: string | null) =>
  new Map(value === null ? [] : automationBundleSchema.parse(JSON.parse(value)).map(({ path, source }) => [path, source]));

/** Builds a git-style unified patch for `UnifiedFileDiff` from the files of two automation versions. */
export function buildCodeDiff(before: string | null, after: string | null): FilesPatchSummary {
  return buildFilesPatch(codeFiles(before), codeFiles(after));
}

export type RestoreItemEffect = "remove" | "clear-policy" | "recreate" | "update";

/** Classifies whether restoring an item removes a newly created resource, clears a policy, re-creates a deleted resource, or updates fields. */
export function restoreItemEffect(
  item: Pick<HistoryRestorePlan["items"][number], "entry" | "changes">,
): RestoreItemEffect {
  if (item.changes.length === 0) return "update";
  const allCleared = item.changes.every((change) => change.after === null) &&
    item.changes.some((change) => change.before !== null);
  if (allCleared) {
    return item.entry.target.kind === "policy" ? "clear-policy" : "remove";
  }
  const allAdded = item.changes.every((change) => change.before === null) &&
    item.changes.some((change) => change.after !== null);
  if (allAdded && item.entry.target.kind !== "policy") {
    return "recreate";
  }
  return "update";
}
