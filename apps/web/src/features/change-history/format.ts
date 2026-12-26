import { exclusionText } from "@/domain/model-exclusion";
import { GLOBAL_POLICY, modelRuleKeySchema, modelRuleOrderSchema, modelRuleRowSchema, modelRuleTrialSchema } from "@alpacawork/contract";
import type { ChangeGroup, ChangeHistoryKind, HistoryEntry, HistoryGit, HistoryMaker, HistoryRestorePlan, HistoryValue, ModelRuleKey } from "@alpacawork/contract";
import { automationBundleSchema } from "@alpacawork/contract/automation-program";
import { i18n } from "@alpacawork/i18n";
import type { TFunction } from "i18next";
import { z } from "zod";
import type { IconName } from "@/components/ui/icon";
import { formatCalendarDate, formatClock } from "@/domain/time";
import { factsSchema } from "@/features/automations/shape";
import { limitItems, whenNotes, whenText } from "@/features/automations/words";
import { buildFilesPatch, type FilesPatchSummary } from "@/features/reader/diff/text-diff";
import { followsFiles, gitForm, type HistoryLine } from "./grouping";
import { localDayKey } from "./place";

export const KIND_ICON: Record<ChangeHistoryKind, IconName> = {
  check: "checks", automation: "play", "automation-approval": "lock", policy: "compass", "model-rule": "cube",
  skill: "book", file: "file", git: "changes",
};

/** The ink a kind takes where kinds are told apart by it. Files and Git, which are not settings, keep the second ink. */
export const KIND_INK: Record<ChangeHistoryKind, string> = {
  check: "text-kind-check", automation: "text-auto", "automation-approval": "text-auto", policy: "text-kind-policy",
  "model-rule": "text-kind-model", skill: "text-muted", file: "text-muted", git: "text-muted",
};

export function targetOpenIcon(kind: ChangeHistoryKind): IconName {
  return kind === "git" ? "file" : KIND_ICON[kind];
}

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

/** Readable target name for history rows, translating scope-level entries and resolving project titles. */
export function historyEntryTitle(
  entry: Pick<HistoryEntry, "target" | "project" | "title" | "taskTitle">,
  t: TFunction<"changes">,
  projects: ReadonlyMap<string, string>,
): string {
  if (entry.target.kind === "git") return entry.taskTitle ?? entry.title;
  if (entry.target.kind === "policy") return entry.target.id === GLOBAL_POLICY ? t("panels:settings.policy.global") : t("line.policyOf", { name: entry.title });
  if (entry.target.kind === "model-rule") {
    const key = modelRuleKeySchema.parse(JSON.parse(entry.target.id));
    if (key.kind === "row") return entry.title;
    return t("line.modelOf", { name: key.work !== null ? entry.title : t(key.coordinator ? "panels:models.coordinator" : "panels:models.default") });
  }
  if (entry.target.kind === "automation-approval") {
    if (entry.target.id === "global" || entry.project === null) return t("scope.global");
    return projects.get(entry.project) ?? entry.title;
  }
  return entry.title;
}

/** What a task changed in Git: a lone pull request by its name, the rest by their number, as a bare SHA says nothing here. */
function gitRefsLabel(t: TFunction<"changes">, refs: readonly HistoryEntry[]): string {
  const pulls = refs.filter((ref) => gitForm(ref) === "pull");
  const commits = refs.filter((ref) => gitForm(ref) === "commit");
  return [
    refs.some((ref) => gitForm(ref) === "uncommitted") && t("action.uncommitted"),
    pulls.length > 1 ? t("git.pulls", { count: pulls.length }) : pulls[0]?.title,
    commits.length > 0 && t("git.commits", { count: commits.length }),
  ].filter(Boolean).join(" · ");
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

/** What a line's changes came to: what of the thing changed, whether it came or went, and who did that. */
export type LineEffect = {
  /** In one word, which reads as what `by` did; for Git, its references and files. */
  did: string;
  /** What of the thing it was done to, where that is known. */
  of?: string;
  tone: "added" | "removed" | "changed" | "plain";
  /** Of several who did it, an automation, as its changes come unasked. */
  by: HistoryMaker;
};

/** How many files a line is about; null where its references may repeat one. */
function lineFiles({ entries, refs }: Pick<HistoryLine, "entries" | "refs">): number | null {
  const said = refs.length === 1 ? refs : entries.filter(followsFiles);
  return said.length === 0 || said.some((entry) => entry.files === null) ? null : said.reduce((sum, entry) => sum + entry.files!, 0);
}

export function lineEffect(t: TFunction<"changes">, line: Pick<HistoryLine, "entry" | "refs" | "entries">): LineEffect {
  const { entry, entries } = line, files = lineFiles(line);
  if (entry.target.kind === "git") {
    const text = [gitRefsLabel(t, refsBesideTitle(line)), files !== null && t("live.files", { count: files })].filter(Boolean).join(" · ");
    return { did: text, tone: "plain", by: entry };
  }
  // What a line's day came to: gone at its end, else new if it began that day.
  const deeds = lineDeeds(entries);
  const action = entry.action !== "removed" && deeds.some((deed) => deed.action === "created") ? "created" : entry.action;
  const makers = deeds.flatMap((deed) => deed.action === action ? [deed.maker] : []), by = makers.find(({ madeBy }) => madeBy) ?? makers[0]!;
  const said = (did: string, tone: LineEffect["tone"], of?: string): LineEffect => ({ did, tone, by, of });
  if (action === "removed") return said(t("line.removed"), "removed");
  if (action === "created") return said(t("line.added"), "added");
  if (action !== "updated") return said(actionLabel(t, action), "changed");
  const fields = [...new Set(entries.flatMap(({ check }) => check?.fields ?? []))];
  const of = fields.length === 1 ? fieldLabel(t, fields[0]!) : fields.length > 1 ? t("line.conditions") : files !== null && files > 1 ? t("live.files", { count: files }) : undefined;
  return said(t("line.changed"), "changed", of);
}

/** The words beside a line's mark: the kind of thing it is, and the folder a check is in. */
export function lineKindName(t: TFunction<"changes">, entry: Pick<HistoryEntry, "target" | "action" | "check">): string {
  if (entry.target.kind === "git") return t(gitForm(entry) === "pull" ? "line.pull" : "line.commit");
  return [t(entry.target.kind === "model-rule" ? "line.model" : `kind.${entry.target.kind}`), entry.check?.folder].filter(Boolean).join(" · ");
}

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

export function gitStatusLabel(t: TFunction<"changes">, status: HistoryGit["status"]): string {
  return t(`gitStatus.${status}`);
}

export function fieldLabel(t: TFunction<"changes">, label: HistoryValue["label"]): string {
  return t(`field.${label}`);
}

export function formatEntryClock(atMs: number): string {
  return formatClock(new Date(atMs).toISOString());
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
    add(t("panels:models.exclude"), order.data.exclude.map(exclusionText));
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
  const savedAt = side === "before" ? change.beforeSavedAt : change.afterSavedAt;
  if (savedAt) {
    const at = `${formatCalendarDate(Date.parse(savedAt), Date.now(), language)} ${formatClock(savedAt)}`;
    return [formatVersionNumber(value, t), at].join(t("join"));
  }
  return value;
}

/** The task or the automation whose changes a list shows, which its lines do not name again. */
export type ListedFor = { inTask?: string; inAutomation?: string };

/** Who or what made a change: the automation behind its task, or else the task, or else a person or alpacawork itself. */
export type LineMaker =
  | { by: "automation"; id: string; name: string }
  | { by: "task"; id: string; title: string | null }
  | { by: "actor"; id: string | null };

/** null where the list, or the title of a Git line, names it already. */
export function makerOf({ madeBy, task, taskTitle, actor }: HistoryMaker, git: boolean, { inTask, inAutomation }: ListedFor): LineMaker | null {
  if (task !== null && task === inTask) return null;
  if (madeBy && madeBy.automationId !== inAutomation) return { by: "automation", id: madeBy.automationId, name: madeBy.name };
  if (task === null) return { by: "actor", id: actor };
  return git ? null : { by: "task", id: task, title: taskTitle };
}

/** Who did what a line says, and who else changed the thing, each once. */
export function lineMakers({ entry, entries }: Pick<HistoryLine, "entry" | "entries">, by: HistoryMaker, listedFor: ListedFor): { doer: LineMaker | null; others: LineMaker[] } {
  const named = (maker: HistoryMaker) => makerOf(maker, entry.target.kind === "git", listedFor), key = (maker: LineMaker | null) => maker && `${maker.by} ${maker.id}`;
  const doer = named(by);
  const others = new Map(lineDeeds(entries).flatMap((deed) => {
    const maker = named(deed.maker);
    return maker && key(maker) !== key(doer) ? [[key(maker), maker] as const] : [];
  }));
  return { doer, others: [...others.values()] };
}

/** A person, an AI or alpacawork itself: on its own, or as the maker in the sentence "line.told". */
export function formatActor(actor: string | null, t: TFunction<"changes">, form: "actor" | "maker" = "actor"): string {
  switch (actor) {
    case null: return t(`${form}.unknown`);
    case "human": return t(`${form}.user`);
    case "system": return "alpacawork";
    case "user": case "run": case "coordinator": case "automation": case "deploy": return t(`${form}.${actor}`);
    default: return actor;
  }
}

const codeFiles = (value: string | null) =>
  new Map(value === null ? [] : automationBundleSchema.parse(JSON.parse(value)).map(({ path, source }) => [path, source]));

/** Builds a git-style unified patch for `DiffBlock` from the files of two automation versions. */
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
