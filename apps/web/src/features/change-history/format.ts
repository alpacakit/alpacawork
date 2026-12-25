import { exclusionText } from "@/domain/model-exclusion";
import { GLOBAL_POLICY, modelRuleOrderSchema, modelRuleRowSchema, modelRuleTrialSchema } from "@alpacawork/contract";
import type { ChangeGroup, ChangeHistoryKind, HistoryEntry, HistoryGit, HistoryRestorePlan, HistoryValue, ModelRuleKey } from "@alpacawork/contract";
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

export function kindIcon(kind: ChangeHistoryKind): IconName {
  switch (kind) {
    case "check":
      return "checks";
    case "automation":
      return "play";
    case "automation-approval":
      return "settings";
    case "policy":
      return "settings";
    case "model-rule":
      return "agent";
    case "skill":
      return "file";
    case "file":
    case "git":
      return "code";
  }
}

export function targetOpenIcon(kind: ChangeHistoryKind): IconName {
  return kind === "git" ? "file" : kindIcon(kind);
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
  if (entry.target.kind === "policy" && entry.target.id === GLOBAL_POLICY) return t("panels:settings.policy.global");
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

/** What a Git line says beside its title. */
export function gitLineMeta(t: TFunction<"changes">, line: Pick<HistoryLine, "entry" | "refs">): string {
  return gitRefsLabel(t, refsBesideTitle(line)) || kindLabel(t, "git");
}

/** How many files a line is about: none said where its references may repeat one. */
function lineFiles({ entries, refs }: Pick<HistoryLine, "entries" | "refs">): number | null {
  const said = refs.length === 1 ? refs : entries.filter(followsFiles);
  return said.length === 0 || said.some((entry) => entry.files === null) ? null : said.reduce((sum, entry) => sum + entry.files!, 0);
}

/** A line's title where a day's changes to one thing make one line: a skill's name says little alone. */
export function groupLineTitle(t: TFunction<"changes">, entry: HistoryEntry, projects: ReadonlyMap<string, string>): string {
  const title = historyEntryTitle(entry, t, projects);
  return entry.target.kind === "skill" ? `${kindLabel(t, "skill")} ${title}` : title;
}

/** How many files a line names. */
const NAMES = 3;

/** Said under such a title: which files changed, or why. */
export function groupLineNote(t: TFunction<"changes">, line: Pick<HistoryLine, "entry" | "refs" | "entries">): string | undefined {
  const reason = line.entries.find((entry) => entry.reason)?.reason;
  const said = line.refs.length > 0 ? line.refs : line.entries.filter(followsFiles);
  const names = [...new Set(said.flatMap((entry) => entry.fileNames))], shown = names.slice(0, NAMES);
  if (shown.length > 0) {
    // References may repeat a file, so how many more there are is known only of a single one.
    const hidden = names.length > shown.length || said.some(({ files, fileNames }) => (files ?? 0) > fileNames.length);
    const count = said.length === 1 ? said[0]!.files! - shown.length : undefined;
    return [...shown, ...hidden ? [count === undefined ? t("detail.moreFilesUncounted") : t("detail.moreFiles", { count })] : []].join(" · ");
  }
  return reason ? reasonText(t, reason) : undefined;
}

export const reasonText = (t: TFunction<"changes">, { source, text }: { source: "user" | "system"; text: string }): string =>
  source === "system" ? t(`detail.systemReasons.${text}`, { defaultValue: t("detail.systemReason") }) : text;

/** What a line says beside its title where a day's changes to one thing make one line. */
export function groupLineMeta(t: TFunction<"changes">, line: Pick<HistoryLine, "entry" | "refs" | "entries">): string {
  const { target: { kind } } = line.entry, files = lineFiles(line);
  if (kind === "git") return [files !== null && t("live.files", { count: files }), gitRefsLabel(t, refsBesideTitle(line))].filter(Boolean).join(" · ") || kindLabel(t, "git");
  return [kindLabel(t, kind), line.entries.length > 1 ? t("live.updates", { count: line.entries.length }) : actionLabel(t, line.entry.action)].join(" · ");
}

export const groupName = (t: TFunction<"changes">, group: Pick<ChangeGroup, "name"> | undefined): string =>
  group?.name ?? t("group.builtin");
/** What a group's tab and its Overview card are called. */
export const groupTitle = (t: TFunction<"changes">, group: Pick<ChangeGroup, "name"> | undefined): string =>
  t("group.title", { name: groupName(t, group) });

/** A change in one line without its title: what kind of thing was changed, by its ID where people know it by one, and how. */
export function historyEntrySummary(entry: Pick<HistoryEntry, "target" | "action">, t: TFunction<"changes">): string {
  const values = { action: actionLabel(t, entry.action), target: kindLabel(t, entry.target.kind) };
  return /^[KAP]\d+$/.test(entry.target.id)
    ? t("entryLine", { ...values, target: `${values.target} ${entry.target.id}` })
    : t("entryLineKindOnly", values);
}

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
  when: factsSchema.shape.when.extend({ where: factsSchema.shape.when.shape.where.nullable().transform((where) => where ?? {}) }),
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

export function formatActor(actor: string | null, t: TFunction<"changes">): string {
  if (!actor) return t("actor.unknown");
  if (actor === "deploy") return t("actor.deploy");
  if (actor === "user" || actor === "human") return t("actor.user");
  if (actor === "system") return t("actor.system");
  if (actor === "run" || actor === "coordinator" || actor === "automation") return t(`actor.${actor}`);
  return actor;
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
