/** How the bar and its menu say an agent's plan limits (contract: agent-limits). */
import { AGENT_ADAPTERS } from "@alpacawork/contract/agent-adapters";
import { futureLimitResetAt, isLimitSpent, isLimitWindowCurrent, isLimitWindowHolding, type AgentLimits, type AgentLimitsResponse, type LimitWindow } from "@alpacawork/contract/agent-limits";

/** From here a window is close to its limit, and at 100 it is spent. */
const LIMIT_NEAR = 80;
export type LimitTone = "normal" | "near" | "spent";
export const limitTone = (percent: number): LimitTone => isLimitSpent(percent) ? "spent" : percent >= LIMIT_NEAR ? "near" : "normal";

/** The window that stops the agent first: the fullest one. */
const tightestWindow = (windows: readonly LimitWindow[]): LimitWindow | null =>
  windows.reduce<LimitWindow | null>((tightest, window) => !tightest || window.usedPercent > tightest.usedPercent ? window : tightest, null);

/** The windows that hold a stack row back: the account's own, and its model's or its model family's (the provider's
 *  "Fable" holds the row's "fable" but not "fablet", its "Gemini" the row's "gemini-4-neon"). */
const rowWindows = (windows: readonly LimitWindow[], model: string | null): LimitWindow[] =>
  windows.filter(window => window.model === null || model !== null && (model.toLowerCase() + '-').startsWith(window.model.toLowerCase() + '-'));

/** When a spent window lets its row work again; one of no reset time, never as far as anyone knows. */
const backAt = (window: LimitWindow): number => window.resetsAt ? Date.parse(window.resetsAt) : Infinity;

/**
 * What the bar shows, from the stack tasks run on: the first row that can work now.
 * - `limited`: the row's fullest current window.
 * - `reset`: every window that holds the row has reset since it was read: it works, and its new usage is not read yet.
 * - `unknown`: its limits could not be read, its latest read failed (the menu keeps the older figures, saying from when),
 *   or its agent reads only other models' limits (Antigravity's Gemini, for a row on Claude).
 * - `unlimited`: nothing holds it (an agent used with an API key, one that reports no limits, or a model outside the plan
 *   whose limits it reports): work goes on there.
 * - `stopped`: every row is held; the row that works again first, by when its windows that hold it have all reset (the
 *   latest of them). A row with a holding window of no reset time has no known return: a known one comes first, and
 *   with none known the first row stands, its window saying no time.
 * Null, and no bar, until some agent's limits are known.
 */
export type BarLimit =
  | { kind: "limited" | "stopped"; agent: AgentLimits; window: LimitWindow }
  | { kind: "reset" | "unknown" | "unlimited"; agent: AgentLimits };
export function barLimit({ agents, stack }: AgentLimitsResponse, now: number): BarLimit | null {
  if (!agents.some(entry => entry.state === "ok")) return null;
  let first: { agent: AgentLimits; window: LimitWindow; back: number } | null = null;
  for (const row of stack) {
    const agent = agents.find(entry => entry.adapter === row.adapter);
    if (!agent) continue;
    const plan = AGENT_ADAPTERS[row.adapter].limitsModelPrefix;
    if (plan && row.model && !row.model.startsWith(plan)) return { kind: "unlimited", agent };
    if (agent.state === "unavailable" || agent.failedAt !== null) return { kind: "unknown", agent };
    const windows = rowWindows(agent.windows, row.model);
    if (agent.state === "unsupported") return { kind: "unlimited", agent };
    // The agent reads the limits of other models alone: this one's are not known.
    if (windows.length === 0) return { kind: agent.windows.length ? "unknown" : "unlimited", agent };
    const current = windows.filter(window => isLimitWindowCurrent(window, now));
    const fullest = tightestWindow(current);
    if (!fullest) return { kind: "reset", agent };
    if (!isLimitWindowHolding(fullest, now)) return { kind: "limited", agent, window: fullest };
    // It works again once its last holding window resets.
    const window = current.filter(window => isLimitWindowHolding(window, now))
      .reduce((latest, next) => backAt(next) > backAt(latest) ? next : latest);
    if (!first || backAt(window) < first.back) first = { agent, window, back: backAt(window) };
  }
  return first && { kind: "stopped", agent: first.agent, window: first.window };
}

/** How many agents the bar shows side by side: two fit beside the other buttons on a phone, as the name of one did. */
export const BAR_AGENTS = 2;

/**
 * The agents the bar shows, each as `barLimit` says it on that agent's own rows, in the stack's order (the server lists
 * every enabled agent there). Of these, the first `BAR_AGENTS` in a row that include the one work goes on with now, so a
 * spent primary stands beside the fallback that carries on; none, until some agent's limits are known.
 */
export function barLimits(response: AgentLimitsResponse, now: number): BarLimit[] {
  const current = barLimit(response, now);
  if (!current) return [];
  const shown = [...new Set(response.stack.map(row => row.adapter))].flatMap(adapter =>
    barLimit({ agents: response.agents, stack: response.stack.filter(row => row.adapter === adapter) }, now) ?? []);
  const at = shown.findIndex(limit => limit.agent.adapter === current.agent.adapter);
  const start = Math.max(0, at - (BAR_AGENTS - 1));
  return shown.slice(start, start + BAR_AGENTS);
}

type T = (key: string, options?: Record<string, unknown>) => string;

/** Whether a model has a window of its own over the same period as this account window: the account's then says "all models". */
export const besideModelWindow = (window: LimitWindow, windows: readonly LimitWindow[]): boolean =>
  window.model === null && windows.some(other => other.model !== null && other.kind === window.kind && other.minutes === window.minutes);

/** "5 hours", "Weekly", "Weekly (Fable)"; `scoped` (`besideModelWindow`): "Weekly (all models)". */
export function windowLabel(window: LimitWindow, t: T, scoped = false): string {
  const period = window.kind === "other" && window.minutes !== null && window.minutes >= 60
    ? t("chrome:limits.window.hours", { count: Math.round(window.minutes / 60) }) : t(`chrome:limits.window.${window.kind}`);
  return window.model ? t("chrome:limits.window.model", { model: window.model, period })
    : scoped ? t("chrome:limits.window.allModels", { period }) : period;
}

const MINUTE_MS = 60_000;
const roundResetMinute = (at: number): number => Math.ceil(at / MINUTE_MS) * MINUTE_MS;

/** A future reset rounded up for clock labels, which must never promise an earlier reset. */
export function resetDisplayMinute(resetsAt: string | null, now: number): number | null {
  const at = futureLimitResetAt(resetsAt, now);
  return at === null ? null : roundResetMinute(at);
}

/** Within a day, how long until it resets; further off, the day and time it does. */
export function resetWords(resetsAt: string | null, now: number, locale: string, t: T, compact = false): string | null {
  const at = futureLimitResetAt(resetsAt, now);
  if (at === null) return null;
  const left = at - now;
  if (left < 86_400_000) {
    const minutes = Math.ceil(left / MINUTE_MS);
    const hours = Math.floor(minutes / 60);
    if (minutes < 60) return compact ? t("chrome:limits.reset.compactMinutes", { count: minutes }) : t("chrome:limits.reset.inMinutes", { count: minutes });
    const remainder = minutes % 60;
    if (remainder === 0) return compact ? t("chrome:limits.reset.compactWholeHours", { hours }) : t("chrome:limits.reset.inWholeHours", { hours });
    return compact ? t("chrome:limits.reset.compactHours", { hours, minutes: remainder }) : t("chrome:limits.reset.inHours", { hours, minutes: remainder });
  }
  const when = new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" }).format(roundResetMinute(at));
  return compact ? when : t("chrome:limits.reset.at", { when });
}

/** How much of the stopped state the header has room for, from the fullest wording to the word alone. */
export const STOPPED_FORMS = ["full", "compact", "short", "brief", "word"] as const;
export type StoppedForm = typeof STOPPED_FORMS[number];

/** Until when a spent agent stops, in the form the header has room for: "Stopped until Sun 11/29 20:00" (`full`),
 *  the same without the weekday (`compact`), the shorter wording with the date and time (`short`, the time alone when it
 *  is back later today on this device's clock), the day alone when it is not today (`brief`), or the word alone (`word`).
 *  Every form before `word` states when work resumes without cutting the wording off. */
export function stoppedWords(window: LimitWindow, now: number, locale: string, t: T, form: StoppedForm = "full"): string {
  const at = resetDisplayMinute(window.resetsAt, now);
  if (at === null || form === "word") return t("chrome:limits.stopped");
  const date = new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric" });
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" });
  if (form === "full") return t("chrome:limits.stoppedUntil", { when: new Intl.DateTimeFormat(locale,
    { month: "numeric", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" }).format(at) });
  if (form === "compact") return t("chrome:limits.stoppedUntil", { when: new Intl.DateTimeFormat(locale,
    { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at) });
  const today = new Date(at).toDateString() === new Date(now).toDateString();
  if (today) return t("chrome:limits.stoppedUntilTimeShort", { when: time.format(at) });
  if (form === "brief") return t("chrome:limits.stoppedUntilShort", { when: date.format(at) });
  return t("chrome:limits.stoppedUntilShort", { when: new Intl.DateTimeFormat(locale,
    { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at) });
}

/** The first stopped wording in `forms` that fits the room the header has for it, or null when none fits. */
export function resolveStoppedForm(room: number, widths: Readonly<Record<StoppedForm, number>>): StoppedForm | null;
export function resolveStoppedForm<F extends StoppedForm>(room: number, widths: Readonly<Record<F, number>>, forms: readonly F[]): F | null;
export function resolveStoppedForm(
  room: number,
  widths: Readonly<Partial<Record<StoppedForm, number>>>,
  forms: readonly StoppedForm[] = STOPPED_FORMS,
): StoppedForm | null {
  return forms.find(form => {
    const width = widths[form];
    return width !== undefined && Number.isFinite(width) && width <= room + 0.1;
  }) ?? null;
}

/** When the menu's figures were read: the oldest of the agents whose latest read worked. One whose latest read failed
 *  says so itself (`staleWords`); none when every read failed. */
export const limitsReadAt = (agents: readonly AgentLimits[]): string | null =>
  agents.flatMap(agent => agent.failedAt === null && agent.observedAt !== null ? [agent.observedAt] : []).sort()[0] ?? null;

/** An agent whose latest read failed: "Could not read again: these are from 13:02" (with the day when not today). */
export function staleWords(observedAt: string, now: number, locale: string, t: T): string {
  const at = Date.parse(observedAt);
  const today = new Date(at).toDateString() === new Date(now).toDateString();
  const time = new Intl.DateTimeFormat(locale, today ? { hour: "numeric", minute: "2-digit" }
    : { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at);
  return t("chrome:limits.stale", { time });
}

/** "Updated 3 min ago", or "Updated just now". */
export function readWords(observedAt: string | null, now: number, t: T): string | null {
  if (!observedAt) return null;
  const minutes = Math.floor((now - Date.parse(observedAt)) / 60_000);
  return minutes < 1 ? t("chrome:limits.readNow") : t("chrome:limits.readAgo", { count: minutes });
}
