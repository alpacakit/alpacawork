import { modelRuleOrderSchema, modelRulePolicySchema, modelRuleTrialSchema } from "@alpacawork/contract";
import type { ChangeHistoryKind, HistoryEntry, HistoryGit, HistoryRestorePlan, HistoryValue, ModelRuleKey } from "@alpacawork/contract";
import type { TFunction } from "i18next";
import type { IconName } from "@/components/ui/icon";
import { formatCalendarDate, formatClock } from "@/domain/time";
import { buildFilesPatch, type FilesPatchSummary } from "@/features/reader/diff/text-diff";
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
): string {
  const projectName = (project: string | null) => project ? projects.get(project) ?? project : t("panels:models.global");
  if (key.kind === "policy") return [projectName(key.project), t("panels:models.policy")].join(" › ");
  const role = key.role === "*"
    ? t(key.project || key.work ? "panels:models.any" : "panels:models.default")
    : t(`panels:models.${key.role}`);
  const target = key.target
    ? key.target.kind === "folder"
      ? `${t("panels:models.folder")} · ${key.target.folder}`
      : [key.target.check, key.target.folder].filter(Boolean).join(" · ")
    : null;
  return [projectName(key.project), key.work, role, target].filter(Boolean).join(" › ");
}

/** Readable target name for history rows, translating scope-level entries and resolving project titles. */
export function historyEntryTitle(
  entry: Pick<HistoryEntry, "target" | "project" | "title">,
  t: TFunction<"changes">,
  projects: ReadonlyMap<string, string>,
): string {
  if (entry.target.kind === "automation-approval") {
    if (entry.target.id === "global" || entry.project === null) return t("scope.global");
    return projects.get(entry.project) ?? entry.title;
  }
  return entry.title;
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

export function formatEntryClock(atMs: number, _language?: string): string {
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

function formatMinutes(t: TFunction<"changes">, minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return t("automations:duration.minutes", { count: rest });
  return rest
    ? t("automations:duration.hoursMinutes", { hours, minutes: rest })
    : t("automations:duration.hours", { count: hours });
}

export function formatVersionNumber(version: string, t: TFunction<"changes">): string {
  return /^\d+$/.test(version) ? t("automations:code.versionNumber", { number: version }) : version;
}

/** Formats serialized `config.limits` JSON into the same localized wording used by Automations, or null when empty. */
function resolveLimitsValue(raw: string, t: TFunction<"changes">): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw;
  }
  if (parsed === null) return null;
  if (typeof parsed !== "object" || Array.isArray(parsed)) return raw;
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0) return null;

  const parts: string[] = [];
  for (const [key, value] of entries) {
    if (value === undefined || value === null) continue;
    if (key === "perDay" && typeof value === "number") {
      parts.push(`${t("automations:limits.label.perDay")}: ${t("automations:limits.perDay", { count: value })}`);
    } else if (key === "aiCallsPerDay" && typeof value === "number") {
      parts.push(`${t("automations:limits.label.aiCallsPerDay")}: ${t("automations:limits.perDay", { count: value })}`);
    } else if (key === "tasksPerRun" && typeof value === "number") {
      parts.push(
        `${t("automations:limits.label.tasksPerRun")}: ${
          value > 0
            ? t("automations:limits.tasksPerRun", { count: value })
            : t("automations:limits.tasksPerRunZero")
        }`,
      );
    } else if (key === "timeoutMinutes" && typeof value === "number") {
      parts.push(`${t("automations:limits.label.timeout")}: ${formatMinutes(t, value)}`);
    } else if (key === "waitForPrevious" && typeof value === "boolean") {
      parts.push(
        `${t("automations:limits.label.overlap")}: ${
          value ? t("automations:limits.waitsForPrevious") : t("automations:limits.noWaitForPrevious")
        }`,
      );
    } else if (key === "cooldownMinutes" && typeof value === "number") {
      parts.push(
        `${t("automations:limits.label.cooldown")}: ${
          value > 0
            ? t("automations:limits.cooldown", { span: formatMinutes(t, value) })
            : formatMinutes(t, 0)
        }`,
      );
    } else if (key === "until" && typeof value === "string" && value) {
      parts.push(`${t("automations:limits.label.until")}: ${t("automations:limits.until", { date: value })}`);
    } else if (key === "timezone" && typeof value === "string" && value) {
      parts.push(`${t("automations:limits.label.timezone")}: ${value}`);
    } else {
      parts.push(`${key}: ${typeof value === "object" ? JSON.stringify(value) : String(value)}`);
    }
  }
  return parts.length > 0 ? parts.join(t("join")) : raw;
}

export function formatLimitsValue(raw: string, t: TFunction<"changes">): string {
  return resolveLimitsValue(raw, t) ?? t("diff.empty");
}

function modelSettingsValue(
  label: "modelOrder" | "modelPolicy" | "modelTrial",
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
  const agentText = (agent: string, values?: Record<string, string | number | boolean | null>) => {
    const settings = Object.entries(values ?? {}).map(([key, selected]) => `${key}=${selected}`);
    return [agent, ...settings].join(" · ");
  };

  if (label === "modelTrial") {
    const trial = modelRuleTrialSchema.safeParse(value);
    return trial.success ? agentText(trial.data.reviewer.agent, trial.data.reviewer.values) : raw;
  }
  if (label === "modelOrder") {
    const order = modelRuleOrderSchema.safeParse(value);
    if (!order.success) return raw;
    if (order.data.cleared) lines.push(t("panels:models.cleared"));
    if (order.data.description) add(t("panels:models.description"), [order.data.description]);
    order.data.prefix.forEach((item, index) => lines.push(
      item === "stop" ? t("panels:models.fixed") : `${index + 1}. ${agentText(item.agent, item.values)}`,
    ));
    add(t("panels:models.prefer"), order.data.preferTo);
    add(t("panels:models.exclude"), order.data.exclude.map((entry) => JSON.stringify(entry)));
  } else {
    const policy = modelRulePolicySchema.safeParse(value);
    if (!policy.success) return raw;
    add(t("panels:models.works"), policy.data.works);
    add(t("panels:models.description"), (policy.data.descriptions ?? []).map(({ work, text }) => `${work} · ${text}`));
    add(t("panels:models.efforts"), policy.data.efforts.map(({ agent, model, effort }) => agentText(agent, { model, effort })));
    add(t("panels:models.exclude"), policy.data.exclude.map((entry) => JSON.stringify(entry)));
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
  if (change.label === "modelOrder" || change.label === "modelPolicy" || change.label === "modelTrial") {
    return modelSettingsValue(change.label, value, t);
  }
  if (change.label === "modelState" && (value === "normal" || value === "temporary" || value === "trial")) {
    return t(`panels:models.${value}`);
  }
  if (change.label === "limits") {
    return resolveLimitsValue(value, t);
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

export function formatDiffValue(change: HistoryValue, side: "before" | "after", t: TFunction<"changes">, language: string): string {
  return resolveDiffValue(change, side, t, language) ?? t("diff.empty");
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

const FILE_HEADER = /^\/\/ ([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)$/;

function parseCodeFiles(text: string | null): Map<string, string> {
  const files = new Map<string, string>();
  if (text === null || text === "") return files;
  const lines = text.split("\n");
  if (!FILE_HEADER.test(lines[0] ?? "")) {
    files.set("main.ts", text);
    return files;
  }
  let currentPath: string | null = null;
  let buffer: string[] = [];
  for (const line of lines) {
    const match = FILE_HEADER.exec(line);
    if (match) {
      if (currentPath !== null) files.set(currentPath, buffer.join("\n"));
      currentPath = match[1]!;
      buffer = [];
    } else if (currentPath !== null) {
      buffer.push(line);
    }
  }
  if (currentPath !== null) files.set(currentPath, buffer.join("\n"));
  return files;
}

export type CodeDiffSummary = FilesPatchSummary;

/** Builds a git-style unified patch for `DiffBlock` from serialized automation code strings. */
export function buildCodeDiff(before: string | null, after: string | null): CodeDiffSummary {
  return buildFilesPatch(parseCodeFiles(before), parseCodeFiles(after));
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
