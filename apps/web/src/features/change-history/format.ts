import { exclusionText } from "@/domain/model-exclusion";
import { modelRuleOrderSchema, modelRuleRowSchema, modelRuleTrialSchema } from "@alpacawork/contract";
import type { ChangeHistoryKind, HistoryEntry, HistoryGit, HistoryRestorePlan, HistoryValue, ModelRuleKey } from "@alpacawork/contract";
import { automationBundleSchema } from "@alpacawork/contract/automation-program";
import { i18n } from "@alpacawork/i18n";
import type { TFunction } from "i18next";
import { z } from "zod";
import type { IconName } from "@/components/ui/icon";
import { formatCalendarDate, formatClock } from "@/domain/time";
import { factsSchema } from "@/features/automations/shape";
import { limitItems, whenNotes, whenText } from "@/features/automations/words";
import { buildFilesPatch, type FilesPatchSummary } from "@/features/reader/diff/text-diff";
import { isPullRequest, type HistoryLine } from "./grouping";
import { localDayKey } from "./place";

export function kindIcon(kind: ChangeHistoryKind): IconName {
  switch (kind) {
    case "check":
      return "checks";
    case "automation":
      return "play";
    case "automation-approval":
      return "settings";
    case "project-policy":
      return "settings";
    case "model-rule":
      return "agent";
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
  if (entry.target.kind === "automation-approval") {
    if (entry.target.id === "global" || entry.project === null) return t("scope.global");
    return projects.get(entry.project) ?? entry.title;
  }
  return entry.title;
}

/** What a task changed in Git: a lone pull request or commit by its name, several by their number. */
function gitRefsLabel(t: TFunction<"changes">, refs: readonly HistoryEntry[]): string {
  const pulls = refs.filter(isPullRequest);
  const commits = refs.filter((ref) => !isPullRequest(ref));
  return [
    pulls.length > 1 ? t("git.pulls", { count: pulls.length }) : pulls[0]?.title,
    commits.length > 1 ? t("git.commits", { count: commits.length }) : commits[0]?.title,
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
  if (actor === "user" || actor === "human") return t("actor.user");
  if (actor === "system") return t("actor.system");
  if (actor === "run" || actor === "coordinator" || actor === "automation") return t(`actor.${actor}`);
  return actor;
}

const HTTP_URL = /^https?:\/\//i;
const normalizeRef = (value: string) => value.replace(/\s+/g, "").toLowerCase();

/** Concise ref for Git metadata row, omitting raw URLs and values already shown as `entry.target.id`. */
export function displayGitRef(entry: Pick<HistoryEntry, "target">, git: Pick<HistoryGit, "type" | "ref" | "url">): string | null {
  const ref = git.ref.trim();
  if (!ref || HTTP_URL.test(ref)) return null;
  if (git.url && ref === git.url.trim()) return null;
  const candidate = git.type === "commit" ? ref.slice(0, 7) : ref;
  if (normalizeRef(candidate) === normalizeRef(entry.target.id)) return null;
  return candidate;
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
    return item.entry.target.kind === "project-policy" ? "clear-policy" : "remove";
  }
  const allAdded = item.changes.every((change) => change.before === null) &&
    item.changes.some((change) => change.after !== null);
  if (allAdded && item.entry.target.kind !== "project-policy") {
    return "recreate";
  }
  return "update";
}
