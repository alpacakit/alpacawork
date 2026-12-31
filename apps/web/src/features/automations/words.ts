import { automationEventKindSchema } from "@alpacawork/contract/automation-program";
import { stateWord } from "@/components/ui/tone";
import { taskStateSchema } from "@alpacawork/contract/fields";
import type { TFunction } from "i18next";
import { clockText, dayFrom, scheduleShape, type ScheduleDays, type ScheduleTimes } from "@/domain/automations";
import { launchName } from "@/domain/agent-label";
import { formatLogDay } from "@/domain/time";
import { workTimeWords } from "@/domain/work-time-words";
import type { Facts, Operation, Run } from "./shape";
import { outcomeWord } from "./home-data";
import { knownWords, reasonWords, say } from "./reason-words";

export { knownWords, outcomeWord, reasonWords };

/**
 * An automation said in the screen's words, made here from the facts the server took from its `config` and from its
 * runs: the AI that wrote the program writes none of these lines, so what the person reads of when it runs and what it
 * may use is what will be held to. Only what each function does is the AI's own words (its JSDoc).
 */
type T = TFunction<"automations">;

export function taskStateText(t: T, value: string): string {
  const state = taskStateSchema.safeParse(value);
  return state.success ? stateWord(state.data, t as unknown as TFunction<"ui">) : value;
}

/** Cumulative execution time: sub-second, whole seconds under a minute, or the shared task work-time wording. */
export function statsDurationText(ms: number, t: T, treeT: TFunction<"tree">): string {
  if (ms <= 0) return "—";
  if (ms < 1000) return t("stats.underSecond");
  if (ms < 60_000) return t("runs.seconds", { seconds: Math.round(ms / 1000) });
  return workTimeWords(ms, treeT);
}

/** The screen's own time zone: a schedule kept in another one says which. */
export const screenZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const joined = (t: T, items: (string | number)[]) => items.join(t("schedule.partsJoin"));

/** The times of a day a schedule runs at: "9:00", "every 30 minutes", "every hour from 9:00 to 17:00". */
function timesText(t: T, times: ScheduleTimes): string {
  if (times.kind === "at") return joined(t, times.times.map(clockText));
  if (times.kind === "everyMinutes") return t("schedule.everyMinutes", { count: times.minutes });
  if (times.kind === "hourly") return t("schedule.hourly", { count: times.minutes.length, minute: joined(t, times.minutes) });
  if (times.kind === "everyHours") return t("schedule.everyHours", { count: times.hours, minute: String(times.minute).padStart(2, "0") });
  const range = { from: clockText(times.from), to: clockText(times.to) };
  return times.everyMinutes % 60 ? t("schedule.betweenMinutes", { ...range, count: times.everyMinutes })
    : t("schedule.betweenHours", { ...range, count: times.everyMinutes / 60 });
}

/** The days a schedule runs on, with its times: "Weekdays 9:00", "Every day 9:00, in January". */
function daysText(t: T, days: ScheduleDays, scheduled: ScheduleTimes): string {
  const ownTimes = timesText(t, scheduled), times = inside(ownTimes);
  if (days.kind === "monthly") return t("schedule.monthly", { count: days.days.length, day: joined(t, days.days), times });
  // A leap year, so that 29 February is a date.
  if (days.kind === "yearly") return t("schedule.yearly", {
    dates: joined(t, days.dates.map(({ month, day }) => t("schedule.date", { date: Date.UTC(2024, month - 1, day) }))), times,
  });
  const goesAroundTheDay = scheduled.kind !== "at" && scheduled.kind !== "between";
  const text = days.kind === "weekly" ? t("schedule.weekly", { days: joined(t, days.days.map(day => say(t, `weekday.${day}`))), times })
    : days.kind === "daily" && goesAroundTheDay ? ownTimes : say(t, `schedule.${days.kind}`, { times });
  return days.months ? t("schedule.inMonths", {
    months: joined(t, days.months.map(month => t("schedule.month", { date: Date.UTC(2024, month - 1, 1) }))), text,
  }) : text;
}

/** When a schedule runs: "Every day 9:00", "Weekdays 9:00", "Every 30 minutes"… */
export function scheduleText(t: T, cron: string, timezone: string): string {
  const shape = scheduleShape(cron);
  // A schedule the screen has no words for is said by the cron it keeps, so two of them can be compared.
  const text = shape ? either(t, shape.days.map(days => daysText(t, days, shape.times))) : t("schedule.custom", { cron: cron.trim() });
  return timezone === screenZone() ? text : t("schedule.zone", { text, zone: timezone });
}

const listOf = (value: unknown): string[] => typeof value === "string" ? [value] : Array.isArray(value) ? value.filter(item => typeof item === "string") : [];

type Trigger = Facts["when"]["on"][number];

/** Who acted or was addressed, inside a sentence: "you", "the owner's AI". */
export const whoText = (t: T, who: string) => say(t, `trigger.who.${who}`);

/** Whether an action is a state the task came to; a hold is laid over one. */
const isBaseState = (event: string, action: string) => event === "task" && action !== "held" && taskStateSchema.safeParse(action).success;

/** One kind of happening named on its own: "completion report", or the state a task came to. */
export function happeningText(t: T, event: string, action: string): string {
  return isBaseState(event, action) ? taskStateText(t, action) : say(t, `trigger.what.${event}.${action}`);
}

/** The choices of one filter, any of which will do: "you or the coordinator". */
const anyOf = (t: T, items: string[]) => t("trigger.or", { items });

/** Who or what one trigger is narrowed to: who caused it, whose AI it was, the AI addressed, the skills a task used. */
function narrowing(t: T, where: Trigger["where"]): string[] {
  const names = (value: unknown) => anyOf(t, listOf(value).map(who => whoText(t, who)));
  const addressed = where.to ?? where.askedTo;
  return [where.role ? t("trigger.role", { who: names(where.role) }) : where.by ? t("trigger.by", { who: names(where.by) }) : "",
    addressed ? t("trigger.to", { who: names(addressed) }) : "",
    where.skills ? t("trigger.used", { skills: anyOf(t, listOf(where.skills)) }) : ""].filter(Boolean);
}

/** What else must hold: only tasks I asked for; only words that hold a text; what automations cause as well. */
const conditionsOf = (t: T, where: Trigger["where"]): string[] => [
  where.userRequestedOnly === true ? t("trigger.mine") : "",
  typeof where.contains === "string" ? t("trigger.contains", { text: where.contains }) : "",
  where.includeAutomated === true ? t("trigger.includeAutomated") : ""].filter(Boolean);

/** A sentence set inside another one; a name in capitals ("AI") keeps them, a word of one letter does not. */
const inside = (text: string) => text.replace(/^\p{Lu}(?=\p{Ll}|\s)/u, letter => letter.toLowerCase());

/** Two ways to start said as one sentence: "When a task is created, or when a comment is added". */
function either(t: T, texts: string[]): string {
  return texts.reduce((first, second) => t("trigger.orWhen", { first, second: inside(second) }));
}

/** What one trigger starts on, a sentence for each: the state a task came to, and what else happened to it. */
function triggerTexts(t: T, { event, before, where }: Trigger, timezone: string): string[] {
  if (event === "schedule") return [t("trigger.schedule", { text: scheduleText(t, typeof where.cron === "string" ? where.cron : "", timezone) })];
  if (event === "signal") return [t("trigger.signal")];
  if (!automationEventKindSchema.safeParse(event).success) return [t("trigger.other", { event })];
  const actions = listOf(where.action);
  const states = actions.filter(action => isBaseState(event, action));
  const others = actions.filter(action => !states.includes(action));
  const texts: string[] = [];
  if (states.length) {
    const words = (values: string[]) => anyOf(t, values.map(state => taskStateText(t, state)));
    const to = words(states);
    texts.push(where.from ? t("trigger.stateFromTo", { from: words(listOf(where.from)), to }) : t("trigger.state", { to }));
  }
  if (others.length > 1) {
    const items = anyOf(t, others.map(action => happeningText(t, event, action)));
    texts.push(before ? t("trigger.manyBefore", { items }) : t("trigger.many", { items }));
  }
  // An event with one action may leave it out.
  else if (others.length || !states.length) texts.push(say(t, `trigger.${before ? "before" : "when"}.${event}.${others[0] ?? (event === "comment" ? "added" : "sent")}`));
  return texts;
}

/**
 * When it runs, as one sentence, from what `config` starts on: a schedule, a signal, or what happens on tasks. What
 * narrows one trigger stands with each sentence it takes; with several, so does what else must hold, since it holds for that one only.
 */
export function whenText(t: T, when: Facts["when"], timezone: string, compact = false): string {
  if (compact && when.on[0]?.event === "signal") return t("trigger.signalShort");
  return either(t, when.on.flatMap(trigger => {
    const notes = [...narrowing(t, trigger.where), ...when.on.length > 1 ? conditionsOf(t, trigger.where).map(inside) : []];
    const texts = triggerTexts(t, trigger, timezone);
    return notes.length ? texts.map(text => t("trigger.narrowed", { text, notes: notes.join(t("join")) })) : texts;
  }));
}

/** What else must hold for its one trigger, a line under the sentence. */
export const whenNotes = (t: T, when: Facts["when"]): string[] => when.on.length === 1 ? conditionsOf(t, when.on[0]!.where) : [];

/** What turning it on lets it change on its way, whose words they are said with each, and whether an AI may have to write them again. */
export function changesTexts(t: T, when: Facts["when"], locale: string): string[] {
  let sendsBack = false;
  const changed = when.on.filter(({ before }) => before).flatMap(({ event, where }) => {
    const takes = (values: unknown, value: string) => { const listed = listOf(values as Trigger["where"][string]); return !listed.length || listed.includes(value); };
    // Only an AI has a role; what automations write is left alone unless it is asked for.
    const roles = listOf(where.role).length > 0, yours = !roles && takes(where.by, "user"), ais = takes(where.by, "ai") || takes(where.by, "coordinator");
    const automated = !roles && !!where.includeAutomated && takes(where.by, "automation");
    const words = (kind: "requests" | "answers" | "sendBacks" | "notes", toYou = true) =>
      [...yours && toYou ? [t(`band.change.your.${kind}`)] : [], ...ais ? [t(`band.change.ai.${kind}`)] : [],
        ...automated && (kind === "requests" || kind === "notes") ? [t(`band.change.automations.${kind}`)] : []];
    switch (event) {
      case "request": return listOf(where.to).length && !takes(where.to, "coordinator") && !takes(where.to, "owner") ? words("requests", false)
        : listOf(where.to).length === 1 && takes(where.to, "coordinator") ? yours ? [t("band.change.your.requests")] : [] : words("requests");
      case "question": sendsBack ||= takes(where.action, "asked");
        return [...takes(where.action, "asked") ? [t("band.change.ai.questions")] : [], ...takes(where.action, "answered") ? words("answers") : []];
      case "report": { const reports = takes(where.action, "progress") || takes(where.action, "done"); sendsBack ||= reports;
        return [...reports ? [t("band.change.ai.reports")] : [], ...takes(where.action, "sent_back") ? words("sendBacks") : []]; }
      case "comment": sendsBack ||= ais; return words("notes");
      case "reply": return [...takes(where.role, "coordinator") && takes(where.by, "coordinator") ? [t("band.change.replies")] : [], ...takes(where.role, "member") && takes(where.by, "ai") ? [t("band.change.results")] : []];
      default: return [];
    }
  });
  return changed.length ? [t("band.changesWords", { items: new Intl.ListFormat(locale).format(new Set(changed)) }), ...sendsBack ? [t("band.changesSendBack")] : []] : [];
}

/** When the next run starts, in the screen's own time: "tomorrow 9:00". */
export function nextText(t: T, next: string, now: Date, locale: string): string {
  const at = new Date(next);
  const day = dayFrom(at, now);
  const time = clockText({ hour: at.getHours(), minute: at.getMinutes() });
  if (day !== "other") return t(`next.${day}`, { time });
  return t("next.other", { date: formatLogDay(next, locale), time });
}

/** A span of minutes: "30 minutes", "2 hours", "1 hour 30 minutes". */
function minutesText(t: T, minutes: number): string {
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (!hours) return t("duration.minutes", { count: rest });
  return rest ? t("duration.hoursMinutes", { hours, minutes: rest }) : t("duration.hours", { count: hours });
}

export type LimitItem = { key: string; label: string; value: string };

/**
 * Every limit declared in `config.limits` (plus `config.timezone`), separated into named rows so per-day run limits
 * and AI call limits are immediately distinguishable; one that changes nothing (no wait, the screen's own zone) is left out.
 */
export function limitItems(t: T, { limits, when }: Pick<Facts, "limits"> & Partial<Pick<Facts, "when">>): LimitItem[] {
  const items: LimitItem[] = [
    { key: "perDay", label: t("limits.label.perDay"), value: t("limits.perDay", { count: limits.perDay }) },
    // The configured value is said as it is, whichever stage asks an AI (condition, run, or only `tasks.create`):
    // working it out from how the AIs are used hid a set limit from the person who set it.
    { key: "aiCallsPerDay", label: t("limits.label.aiCallsPerDay"), value: t("limits.perDay", { count: limits.aiCallsPerDay }) },
  ];
  items.push({ key: "tasksPerRun", label: t("limits.label.tasksPerRun"),
    value: limits.tasksPerRun > 0 ? t("limits.tasksPerRun", { count: limits.tasksPerRun }) : t("limits.tasksPerRunZero") });
  items.push({ key: "timeoutMinutes", label: t("limits.label.timeout"), value: minutesText(t, limits.timeoutMinutes) });
  if (limits.valueWithinSeconds !== null)
    items.push({ key: "valueWithinSeconds", label: t("limits.label.valueWithin"), value: t("limits.valueWithin", { count: limits.valueWithinSeconds }) });
  // A run that asks no task for work, or handles a value on its way, leaves none behind.
  if (limits.tasksPerRun > 0 && limits.valueWithinSeconds === null)
    items.push({ key: "waitForPrevious", label: t("limits.label.overlap"), value: !limits.waitForPrevious ? t("limits.runsAnyway")
      : when?.on.some(({ event }) => event === "signal") ? t("limits.waitsForPrevious") : t("limits.skipsForPrevious") });
  if (limits.cooldownMinutes > 0)
    items.push({ key: "cooldownMinutes", label: t("limits.label.cooldown"), value: t("limits.cooldown", { span: minutesText(t, limits.cooldownMinutes) }) });
  if (limits.until)
    items.push({ key: "until", label: t("limits.label.until"), value: t("limits.until", { date: limits.until }) });
  // The screen's own zone goes without saying; another one is also said beside the schedule's times.
  if (limits.timezone && limits.timezone !== screenZone())
    items.push({ key: "timezone", label: t("limits.label.timezone"), value: limits.timezone });
  return items;
}

/** An AI row as the input names a model: its model and effort (`haiku(low)`). */
export const aiName = (row: Facts["ai"][number]) => launchName({ agent: row.agent, values: { ...row.model ? { model: row.model } : {}, ...row.effort ? { effort: row.effort } : {} } }).full;

/** One label for each kind of AI use when the call has no purpose of its own. */
const aiUsageLabel = {
  agent: (t: T, ai: string) => t("ai.agent", { ai }),
  coordinator: (t: T, ai: string) => t("ai.coordinator", { ai }),
  task: (t: T, ai: string) => t("ai.taskRequest", { ai }),
} satisfies Record<NonNullable<Facts["ai"][number]["use"]>, (t: T, ai: string) => string>;

/**
 * The AI rows split by stage: `condition.agent.run` models belong under Condition, `run`-stage AI calls
 * (`tasks.request`, `tasks.createAndRequest`, `coordinator.run`, or `run.agent.run`) belong under Run, shared AIs appear in both,
 * and AIs whose stage could not be determined statically stay in `other` so they are never misattributed to Condition or Run.
 * A pill says the call's purpose when written, else a default label for the call; the author's alias is never shown.
 */
export function aiPills(t: T, facts: Facts): { condition: string[]; run: string[]; other: string[] } {
  const condition = new Set<string>(), run = new Set<string>(), other = new Set<string>();
  for (const row of facts.ai) {
    const model = aiName(row);
    const ai = row.ownerOrDefault ? t("ai.ownerOrDefault", { ai: model }) : model;
    const label = row.purpose ? t("ai.purpose", { purpose: row.purpose, ai }) : row.use ? aiUsageLabel[row.use](t, ai) : null;
    if (label === null) continue;
    if (row.stage === "condition" || row.stage === "both") condition.add(label);
    if (row.stage === "run" || row.stage === "both") run.add(label);
    if (!row.stage) other.add(label);
  }
  return { condition: [...condition], run: [...run], other: [...other] };
}

/** A sum in US dollars, as short as it reads: $0.0002, $0.12, $3. */
export const usd = (value: number) => value >= 1 ? value.toFixed(2).replace(/\.00$/, "") : value >= 0.01 ? value.toFixed(2) : value.toPrecision(1);

/**
 * A run's line, after its outcome word: what `run` reported it did, why it was skipped (what `condition` said, or the
 * limit it met), what it is waiting for, or why it failed. Null when there is nothing more to say.
 */
export function runLine(t: T, run: Pick<Run, "state" | "summary" | "condition" | "reasonKind" | "reasonText" | "error" | "folded" | "httpStatus">): string | null {
  const folded = run.folded ? t("runs.folded", { count: run.folded + 1 }) : "";
  if (run.state === "done" || run.state === "stopped" && run.summary) return run.summary;
  if (run.state === "skipped") {
    const why = run.condition && !run.condition.run ? t("runs.rejected", { reason: run.condition.reason }) : reasonText(t, run);
    return why && `${why}${folded}`;
  }
  if (run.state === "waiting") return !run.reasonKind || run.reasonKind === "previous_run_active"
    ? t("runs.waitingForPrevious") : reasonText(t, run);
  if (run.state === "failed" || run.state === "stopped") return reasonText(t, run);
  return null;
}

/** What a run's row says in a list: its line, or its outcome (which its mark shows) when there is nothing more to say. */
export function runWords(t: T, run: Parameters<typeof runLine>[1] & Parameters<typeof outcomeWord>[1]): string {
  // A skipped run's line counts the ones folded into it already.
  const folded = run.folded && run.state !== "skipped" ? t("runs.folded", { count: run.folded + 1 }) : "";
  return (runLine(t, run) ?? outcomeWord(t, run)) + folded;
}

/** Why a run did not go through, in words the screen has for the server's kind, else the server's own sentence. */
export function reasonText(t: T, run: Pick<Run, "reasonKind" | "reasonText"> & {
  error?: Pick<NonNullable<Run["error"]>, "code" | "message"> | null; httpStatus?: number | null;
}): string | null {
  if (run.httpStatus != null)
    return t("runs.reason.answered", { status: run.httpStatus });
  // That the program failed says nothing a person can act on: what it wrote itself says why (the server keeps it as
  // the run's reason); a failure the server names (the AI unavailable, the time limit) is said in the screen's words.
  if (programFailed(run)) return run.error?.message || run.reasonText || t("runs.reason.other");
  const code = run.error?.code;
  return (run.reasonKind && reasonWords(t, run.reasonKind, run.reasonText)) || (code && reasonWords(t, code)) || run.reasonText || run.error?.message || (run.reasonKind ? t("runs.reason.other") : null);
}
const GENERAL_FAILURES = new Set(["program_failed", "error", "failed"]);
/** Whether the program itself failed, so its reason is what it wrote rather than words of the screen's. */
export const programFailed = (run: Pick<Run, "reasonKind"> & { httpStatus?: number | null }) =>
  run.httpStatus == null && !!run.reasonKind && GENERAL_FAILURES.has(run.reasonKind);

function operationAiLabel(value: unknown, facts?: Facts): string | null {
  const aliases = typeof value === "string" ? [value] : Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  if (!aliases.length) return null;
  return aliases.map(alias => {
    const row = facts?.ai.find(each => each.name === alias);
    return row ? aiName(row) : alias;
  }).join(", ");
}

/** An operation the program asked of alpacawork, in words: "made task T52 and asked gpt-6.2-sol(medium)", "sent to hooks.slack.com". */
export function operationText(t: T, operation: Operation, facts?: Facts): string {
  const input = (operation.input ?? {}) as Record<string, unknown>;
  if (operation.failed) {
    const status = (operation.result as { status?: unknown } | null)?.status;
    const why = typeof status === "number" ? t("runs.reason.answered", { status }) : operation.code ? reasonWords(t, operation.code) ?? operation.code : null;
    const what = operation.name === "tasks.create" || operation.name === "tasks.createAndRequest"
      ? t("operation.createFailed", { title: typeof input.title === "string" ? input.title : "" })
      : operation.name === "tasks.request"
        ? (operation.target ? t("operation.requestFailed", { task: operation.target }) : t("operation.requestNewFailed"))
      : operation.name === "tasks.stop"
        ? (operation.target ? t("operation.stopFailed", { task: operation.target }) : t("operation.stopNewFailed"))
      : operation.name === "destinations.send" ? t("operation.sendFailed", { host: operation.target ?? "" })
      : operation.name === "destinations.get" ? t("operation.readFailed", { host: operation.target ?? "" })
      : operation.name === "tasks.comment"
        ? (operation.target ? t("operation.commentFailed", { task: operation.target }) : t("operation.commentNewFailed"))
      : operation.name === "folder.put" || operation.name === "folder.edit" ? t("operation.folderFailed")
      : operation.name === "coordinator.run" ? t("operation.runCoordinatorFailed")
      : operation.name === "automation.disable" ? t("operation.disableFailed")
      : operation.name === "settings.set" ? t("operation.settingsFailed")
      : t("operation.otherFailed", { name: operation.name });
    return why ? `${what}${t("colon")}${why}` : what;
  }
  const result = (operation.result ?? {}) as Record<string, unknown>;
  const modelOrder = typeof result.modelSummary === 'string' ? result.modelSummary : undefined;
  if (operation.name === "tasks.create") {
    const id = typeof result.taskId === "string" ? result.taskId : operation.target, title = typeof input.title === "string" ? input.title : "";
    return operation.replaced ? t("operation.wouldCreate", { title }) : t("operation.create", { task: id });
  }
  if (operation.name === "tasks.createAndRequest") {
    const id = typeof result.taskId === "string" ? result.taskId : operation.target, title = typeof input.title === "string" ? input.title : "";
    const ai = modelOrder ?? operationAiLabel(input.ai, facts);
    if (operation.replaced) return ai ? t("operation.wouldCreateAsk", { title, ai }) : t("operation.wouldCreateAskDefault", { title });
    return ai ? t("operation.createAsk", { task: id, ai }) : t("operation.createAskDefault", { task: id });
  }
  if (operation.name === "tasks.request") {
    const ai = modelOrder ?? operationAiLabel(input.ai, facts);
    if (operation.replaced) {
      if (operation.target === null) return ai ? t("operation.wouldRequestNewAi", { ai }) : t("operation.wouldRequestNew");
      return ai ? t("operation.wouldRequestAi", { task: operation.target, ai }) : t("operation.wouldRequest", { task: operation.target });
    }
    const id = typeof result.taskId === "string" ? result.taskId : operation.target;
    return ai ? t("operation.requestAi", { task: id, ai }) : t("operation.request", { task: id });
  }
  if (operation.name === "tasks.stop") {
    if (operation.replaced) return operation.target === null ? t("operation.wouldStopNew") : t("operation.wouldStop", { task: operation.target });
    const id = typeof result.taskId === "string" ? result.taskId : operation.target;
    return t("operation.stop", { task: id });
  }
  if (operation.name === "coordinator.run" && operation.replaced) return t("operation.wouldRunCoordinator");
  if (operation.name === "agent.run" || operation.name === "coordinator.run") {
    const answer = typeof result.reason === "string" ? result.reason
      : typeof result.reply === "string" ? result.reply : "";
    return t("operation.ask", { model: modelOrder ?? operation.usage?.model ?? input.ai ?? "", answer });
  }
  if (operation.name === "destinations.send")
    return operation.replaced ? t("operation.wouldSend", { host: operation.target ?? "" }) : t("operation.sent", { host: operation.target ?? "" });
  // A read leaves nothing outside: it is a read, shown or done.
  if (operation.name === "destinations.get") return t("operation.read", { host: operation.target ?? "" });
  if (operation.name === "tasks.comment") return operation.target === null ? t("operation.commentNew")
    : operation.replaced ? t("operation.wouldComment", { task: operation.target }) : t("operation.comment", { task: operation.target });
  if (operation.name === "folder.put" || operation.name === "folder.edit")
    return t(operation.replaced ? "operation.wouldWriteFolder" : "operation.wroteFolder");
  if (operation.name === "automation.disable") return t(operation.replaced ? "operation.wouldDisable" : "operation.disable");
  if (operation.name === "settings.set") {
    const what = t(operation.replaced ? "operation.wouldSettings" : "operation.settings");
    const chosen = [
      ...typeof input.timezone === "string" ? [`${t("panels:settings.personal.timezone")} ${input.timezone}`] : [],
      ...typeof input.language === "string" ? [`${t("panels:settings.personal.language")} ${t(`panels:settings.personal.option.${input.language}`)}`] : [],
    ];
    return chosen.length ? `${what}${t("colon")}${chosen.join(t("join"))}` : what;
  }
  return t("operation.other", { name: operation.name });
}

/** The one line a sender on this PC runs to send it a signal. */
export const signalCommand = (id: string) => `alpacawork automation signal --automation ${id} --key <KEY> --data-file <FILE>`;

/**
 * A call to its receiving point, as a caller writes it: the URL read from the caller's secret value (never written into
 * a script), a key for each occurrence (a call sent again with it counts once), retried when it did not get through.
 */
export const hookCall = (id: string) =>
  `curl -X POST --retry 5 --retry-connrefused "$ALPACA_${id}_URL" -H 'Content-Type: application/json' -H 'Idempotency-Key: <KEY>' --data @<FILE>`;
