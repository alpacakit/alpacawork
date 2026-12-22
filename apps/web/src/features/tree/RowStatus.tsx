import { totalTokenCounters } from "@alpacawork/contract";
import { OrderTipBody, useOrderWord, useWaitedWord } from "@/features/reader/StartOrder";
import { tokenText } from "@/domain/tokens";
import { useViewStore } from "@/state/view-store";
import { isSentTo } from "@/domain/handed-over";
import { useConversation } from "@/features/coordinator/coordinator";
import { openMessages } from "@/features/coordinator/handed-home";
import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { Tip } from "@/components/ui/tip";
import type { Task } from "@/data/types";
import { RunFigures } from "./token-speed";
import { AgentMark } from "@/components/ui/agent-mark";
import { CapCentred, TextMark } from "@/components/ui/text-mark";
import { crewOf } from "@/domain/people";
import { useConnection } from "@/data/connection";
import { usePeopleStatusFor, useTaskIndexFor } from "@/data/queries";
import { awaitedReasons, type AwaitedReasons } from "@/domain/awaited-reason";
import { asNamedItem } from "@/domain/start-order";
import { useTaskLook } from "@/components/ui/tone";
import { capitalized, dayClock } from "@/domain/day-clock";
import { finishWords } from "@/domain/finish-words";
import { representedWork, rowSection, runningRunsSaid, saysRuns, saysStatus, shortLength, workLength } from "@/domain/row-status";
import { subtreeTokens, taskWorkTime, workTimeMs } from "@/domain/usage";
import { workTimeWords } from "@/domain/work-time-words";
import { finishFactsFor } from "@/features/people/labels";
import { turnReasonKey, turnSentence } from "@/features/reader/TurnReason";
import { causeSentence, runCauseKey, type ErrorCause } from "@/domain/run-labels";
import { formatNoticeTime } from "@/domain/time";
import { resetDisplayMinute } from "@/domain/limits";
import { useClockValue, useNow } from "@/state/clock";
import { useOfflineShown } from "@/data/reach";
import { cn } from "@/lib/utils";
import { taskSetup } from "@/domain/lead";

/** Choosing a task from a tip ends that tip before opening the reader. */
function followOrder(close: () => void, id: string) {
  close();
  useViewStore.getState().openReader(id);
}

type T = (key: string, options?: Record<string, unknown>) => string;
const length = (ms: number, t: T) => {
  const { unit, count } = shortLength(ms);
  return unit === "minutes" ? t("tree:status.length.minutes", { count }) : unit === "hours" ? t("tree:status.length.hours", { count })
    : t("tree:status.length.days", { count });
};

/**
 * The row's one time, at the end of its quiet line: while someone runs on it, how long agents have worked on it and
 * on every task under it, added up; else how long the task has been in its state. The working time is in the working
 * colour, as the stopwatch at the row's start whose time it is, so it reads apart from the expected report beside it;
 * any other usual time is quiet. A word that says the task
 * is not simply at work or waiting (queued, unknown state, not running or disconnected) is in ink, so the
 * rows to look at stand out without a colour of their own. Awaiting review says only the work time, when there is any,
 * never a state time. Out of reach (`useOfflineShown`, not a subscription
 * still opening), a running task's time stands still at what was last received, in grey: it neither counts minutes it
 * cannot see nor says so on every row (the bar's one mark does).
 */
type StatusTone = "working" | "ink" | "muted";
const STATUS_TONE_CLASS: Record<StatusTone, string> = {
  working: "text-working",
  ink: "text-ink",
  muted: "text-muted",
};
const statusAttrs = (status: string, tone: StatusTone) => ({
  "data-row-status": status,
  "data-status-tone": tone,
});

/** The heading uses the same words as the row, without its clock or interactive tips. */
export function useRowStatus(task: Task) {
  const { t } = useTranslation("tree");
  const { status, warning } = task.rowFacts;
  const order = useOrderWord(task);
  const work = representedWork(task);
  // Until the message sent to it has been dealt with, a row with no agent yet is asked for, not waiting in line.
  const requested = useConversation(state => (work === "queued" || status?.kind === "queued") && isSentTo(task, openMessages(state.conversation)));
  const queued = requested ? t("status.requesting") : t("status.queued");
  // Alone and with nobody on it, as when it has just been answered: its past work says nothing of now.
  if (work === "queued" && !task.homeRow?.summary.total) return { kind: "queued", word: queued } as const;
  if (!saysRuns(task) || work || status?.kind === "running") {
    const empty = work ?? "running";
    return { kind: "work", empty, word: empty === "queued" ? queued : t("status.running") } as const;
  }
  // Prerequisites replace a queue or an empty status, never work, a warning or a stop time.
  if (order && (!status || status.kind === "queued")) return { kind: "order", word: order.shown, items: order.items } as const;
  if (!status || !saysStatus(task, status.kind)) return null;
  if (status.kind === "since") return { kind: "since", at: status.at, word: null } as const;
  return { kind: status.kind, word: status.kind === "unclear" ? warningWord(warning, t) : queued } as const;
}

export function StatusTime({ task }: { task: Task }) {
  const { t } = useTranslation("tree");
  const status = useRowStatus(task);
  const elapsed = useClockValue(now => status?.kind === "since" ? length(now - status.at, t) : null);
  if (!status) return null;
  if (status.kind === "work") return <WorkTime task={task} status={status} />;
  if (status.kind === "order") return <TimeTip data={statusAttrs("order", "ink")} shown={status.word} heading={t("reader:order.tip")}
    long={status.word} body={close => <OrderTipBody items={status.items} onFollow={id => followOrder(close, id)} />} className={STATUS_TONE_CLASS.ink} />;
  const { kind } = status;
  const shown = status.word ?? elapsed;
  if (shown === null) return null;
  const quiet = kind === "since";
  const tone: StatusTone = quiet ? "muted" : "ink";
  const long = quiet ? t(task.rowFacts.kind?.kind === "stopped" || task.rowFacts.kind?.kind === "followup"
    ? "status.long.reason" : "status.long.since", { length: shown }) : shown;
  return <TimeTip data={statusAttrs(kind, tone)} shown={shown} heading={quiet ? t("status.tip.elapsed") : null}
    long={long} className={STATUS_TONE_CLASS[tone]} />;
}

/**
 * Which agents run now on a Working row and under it, and how many of each (AgentCounts), just before the row's working
 * time, in grey: the time beside it is the one word of the row in the working colour. The server counts them, so a child
 * no page has loaded counts too. Out of reach it is what was last received.
 */
export function RunningRuns({ task, className }: { task: Task; className?: string }) {
  if (!runningRunsSaid(task)) return null;
  return <RunFigures data-row-running-runs={runningRunsSaid(task)} className={className} tasks={[task]} />;
}

/**
 * A running or Awaiting review row's time, how long agents have worked on the task and the tasks under it, every Run of
 * a responsible or a worker counted whole (two at once count twice: it is what the work cost). Its press says the same
 * total and the task's own part. The walk under the task follows the data (domain/usage taskWorkTime), and the clock
 * only adds the running Runs' time to it, so a tick never walks the tree. Before any Run has started there is no time
 * yet, and a working row says it runs; an Awaiting review row with no time says nothing.
 */
function WorkTime({ task, status }: { task: Task; status: Extract<ReturnType<typeof useRowStatus>, { kind: "work" }> }) {
  const { t } = useTranslation("tree");
  const review = rowSection(task) === "review";
  const index = useTaskIndexFor(task.id);
  const people = usePeopleStatusFor(task.id);
  const times = useMemo(() => taskWorkTime(task.id, index, people.runsByTask), [task.id, index, people]);
  const still = useOfflineShown();
  const receivedAt = useConnection(state => still ? state.lastReceivedAt ?? null : null);
  const hasTime = times.subtree.doneMs !== 0 || times.subtree.runningSince.length > 0;
  // Only a live Run adds the clock's time; with none it returns a constant, so ticks do not redraw a settled time.
  const ticking = times.subtree.runningSince.length > 0;
  const now = useClockValue(now => !hasTime ? null : still ? receivedAt : ticking ? now : 0);
  if (now === null) {
    if (review) return null;
    const { empty, word: shown } = status;
    const emptyTone: StatusTone = empty === "queued" && !still ? "ink" : "muted";
    return <TimeTip data={statusAttrs(empty, emptyTone)} shown={shown} heading={null} long={shown} className={STATUS_TONE_CLASS[emptyTone]} />;
  }
  const subtree = workTimeMs(times.subtree, now), own = workTimeMs(times.own, now);
  const parts = [{ key: "subtree", label: t("status.work.subtree"), value: workTimeWords(subtree, t) },
    { key: "own", label: t("status.work.own"), value: workTimeWords(own, t) }];
  const workTone: StatusTone = still ? "muted" : "working";
  return <TimeTip data={statusAttrs("running", workTone)} shown={workShort(subtree, t)} heading={t("status.work.heading")}
    long={parts.map(part => `${part.label} ${part.value}`).join(t("status.work.separator"))}
    body={<>
      <dl className="m-0 mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-5 gap-y-1">{parts.map(part => <div key={part.key} data-work-time={part.key} className="contents">
        <dt className="text-muted">{part.label}</dt><dd className="m-0 text-right font-medium tabular-nums">{part.value}</dd></div>)}</dl>
      <p data-work-time-note className="m-0 mt-2 text-xs text-muted">{t("status.work.includesRunning")}</p>
      <TokenLines task={task} />
    </>}
    className={STATUS_TONE_CLASS[workTone]} />;
}

/** Recorded tokens from finished Runs on this task and its descendants. */
function TokenLines({ task }: { task: Task }) {
  const { t } = useTranslation("tree");
  const { t: tu } = useTranslation("ui");
  const { tokens, unknown } = subtreeTokens(task.usage, task.usageBelow);
  if (!tokens && unknown === 0) return null;
  const rows = (keys: readonly (keyof NonNullable<typeof tokens>)[], quiet = false) =>
    tokens && <dl className={cn("m-0 mt-1 grid grid-cols-[minmax(0,1fr)_auto] gap-x-5 gap-y-1", quiet && "text-muted")}>{keys.map(key =>
      <div key={key} data-work-token={key} className="contents">
        <dt className={quiet ? undefined : "text-muted"}>{t(`status.tokens.${key}`)}</dt>
        <dd className={cn("m-0 text-right tabular-nums", !quiet && "font-medium")}>{tokenText(tokens[key])}</dd></div>)}</dl>;
  return <section data-work-tokens className="mt-3 border-t border-line pt-2">
    <p className="m-0 text-xs font-medium text-muted">{t("status.tokens.heading")}</p>
    {tokens ? <>
      <dl className="m-0 mt-1 grid grid-cols-[minmax(0,1fr)_auto] gap-x-5 gap-y-1">
        <div data-work-token="total" className="contents">
          <dt className="font-medium text-ink">{t("status.tokens.total")}</dt>
          <dd className="m-0 text-right font-semibold text-ink tabular-nums">{tokenText(totalTokenCounters(tokens))}</dd>
        </div>
        {(["output", "input"] as const).map(key => (
          <div key={key} data-work-token={key} className="contents">
            <dt className="text-muted">{t(`status.tokens.${key}`)}</dt>
            <dd className="m-0 text-right font-medium tabular-nums">{tokenText(tokens[key])}</dd>
          </div>
        ))}
      </dl>
      <p className="m-0 mt-2 text-xs text-muted">{t("status.tokens.cache")}</p>
      {rows(["cacheWrite", "cacheRead"], true)}
      <p className="m-0 mt-2 text-xs text-muted">{t("status.tokens.scope")}</p>
      {unknown > 0 && <p className="m-0 text-xs text-muted">{t("status.tokens.unknown", { count: unknown })}</p>}
    </> : <>
      <dl className="m-0 mt-1 grid grid-cols-[minmax(0,1fr)_auto] gap-x-5 gap-y-1">
        <div data-work-token="total" className="contents">
          <dt className="font-medium text-ink">{t("status.tokens.total")}</dt>
          <dd className="m-0 text-right text-muted">{tu("inbox.widgets.noRecord")}</dd>
        </div>
      </dl>
      <p className="m-0 mt-2 text-xs text-muted">{t("status.tokens.unknownOnly", { count: unknown })}</p>
    </>}
  </section>;
}

/** Work time as the row says it: minutes, then whole hours. It is an amount of work, not a span of the calendar, so it never turns into days. */
function workShort(ms: number, t: T) {
  const { unit, count } = workLength(ms);
  return unit === "minutes" ? t("tree:status.length.minutes", { count }) : t("tree:status.length.hours", { count });
}

/**
 * A row's time said short ("6m", a flag and "14:30"); a press, Enter or Space opens what it means in words, as the reader
 * says it (Tip). It is its own press, over the title's cover on a phone (z-1), and the row's press leaves buttons to
 * themselves (pressOutsideControls), so it never opens the task too; its hit area
 * reaches past its words (before:), up to the row's top and 1px under them, never into the title's line, so a press on
 * the title, even at its top edge, opens the task (e2e/row-time-tip.check.ts).
 */
function TimeTip({ shown, mark, heading, long, body, className, data }: {
  shown: string;
  /** What the open tip shows under its heading when it is more than its long words (the work time's two lines); `long` still names the press. */
  body?: ReactNode | ((close: () => void) => ReactNode);
  /** What says the kind of time before its words (the expected report's flag), part of the press. */
  mark?: ReactNode;
  /** What the time is ("Elapsed", "Expected report"), over its words; none for a word that says itself. */
  heading: string | null;
  long: string; className?: string; data: Record<`data-${string}`, string>;
}) {
  // A word its long words only repeat ("Queued") has nothing to open.
  if (!heading && long === shown) return <span {...data} className={cn("flex-none whitespace-nowrap tabular-nums", className)}>{shown}</span>;
  return <Tip data-time-tip heading={heading} body={body ?? <p>{long}</p>}>
    <button type="button" {...data} aria-label={heading ? `${heading}: ${long}` : long}
      className={cn("relative z-1 flex-none cursor-pointer rounded-sm whitespace-nowrap tabular-nums decoration-dotted underline-offset-3 outline-none",
        "before:absolute before:-inset-x-1 before:-top-2 before:-bottom-px before:content-[''] hover:underline focus-visible:ring-2 focus-visible:ring-ink/40 data-[state=open]:underline",
        className)}>
      {mark}{shown}
    </button>
  </Tip>;
}

/** The warning a row says beside the time, unless the status already says it. */
const rowWarning = (task: Task) => task.rowFacts.status?.kind !== "unclear" ? task.rowFacts.warning : undefined;

/** A warning beside the time, in ink. Cut before the title. */
export function StatusNotes({ task, className }: { task: Task; className?: string }) {
  const { t } = useTranslation("tree");
  const warning = rowWarning(task);
  return warning
    ? <span data-row-note className={cn("min-w-0 truncate whitespace-nowrap text-ink", className)}>{warningWord(warning, t)}</span>
    : null;
}

/**
 * When a task at work is expected to report, in a phone row's quiet line before its one time, as short as a time can be
 * said after a flag: "14:30" (by about then), "14:30+" (not before), "14:30 over" in ink once it has passed, or "?" while
 * the estimate waits for an update; nothing on an Awaiting review row (saysRuns) or with no time.
 * Its press says it in the reader's words. The facts are the reader's and the band's (finishFactsFor), so a past estimate is
 * never said as ahead.
 */
export function ReportTime({ task, className }: { task: Task; className?: string }) {
  return saysRuns(task) ? <ReportWords task={task} className={className} /> : null;
}

/** Its own component, so only a row that may say a time follows the clock and walks the tasks under it. */
function ReportWords({ task, className }: { task: Task; className?: string }) {
  const people = usePeopleStatusFor(task.id);
  const { t } = useTranslation("tree");
  const { t: pt, i18n } = useTranslation("people");
  const index = useTaskIndexFor(task.id);
  const now = useNow();
  const facts = finishFactsFor(task.id, index, people, now);
  if (facts?.kind !== "estimate" && facts?.kind !== "subtree" && facts?.kind !== "pending") return null;
  const words = finishWords(facts, now, pt, i18n.language);
  const time = words.at === null ? "" : dayClock(words.at, now, pt, i18n.language);
  // Shown alone (or leading "{{time}}+"), the time starts with a capital: "Tomorrow 01:20".
  const label = capitalized(time);
  const over = words.tone === "late";
  const shown = facts.kind === "pending" ? t("status.report.pending.short")
    : over ? t("status.report.over", { time })
    : facts.kind === "subtree" && facts.open ? t("status.report.after", { time: label })
    : label;
  const long = facts.kind === "pending" ? t("status.report.pending.long") : words.long;
  return <TimeTip data={{ "data-row-report": over ? "over" : facts.kind }} shown={shown} heading={t("status.tip.report")} long={long}
    mark={<TextMark className="mr-0.5"><Icon name="flag" className="size-3.5" /></TextMark>} className={cn(over ? "text-ink" : "text-muted", className)} />;
}

/**
 * On a row other tasks wait for, which ones, before its state notes; its press lists them by
 * title. Every section says it, the review's too: it is why finishing this row matters now.
 */
export function WaitedNote({ waited, className }: { waited: ReturnType<typeof useWaitedWord>; className?: string }) {
  const { t } = useTranslation("tree");
  if (!waited) return null;
  // It gives way, cut with "…", before the title and the times do: it is a reason to look, not the row's name.
  return <span className={cn("min-w-0 shrink-[50] overflow-hidden text-ellipsis whitespace-nowrap", className)}>
    <TimeTip data={{ "data-row-waited": "" }} shown={waited.shown} heading={t("reader:order.waitedTip")} long={waited.shown}
      body={close => <OrderTipBody items={waited.items} onFollow={id => followOrder(close, id)} />} className="inline text-ink" />
  </span>;
}

/**
 * On a Waiting row, what it waits on: the first of the tasks under it that stopped on an error, wait on a
 * question or a review, or were set aside (domain/awaited-reason), said as that task is said everywhere (useTaskLook),
 * with how many under it are said so.
 * Its press lists them all, each a press that opens it. A row waiting for no such task says none.
 */
export function AwaitedNote({ task }: { task: Task }) {
  return task.homeRow?.section === "awaited" ? <AwaitedBadge task={task} /> : null;
}

function AwaitedBadge({ task }: { task: Task }) {
  const index = useTaskIndexFor(task.id);
  const found = useMemo(() => awaitedReasons(task.id, index), [task.id, index]);
  return found ? <ReasonBadge found={found} /> : null;
}

function ReasonBadge({ found }: { found: AwaitedReasons }) {
  const { t } = useTranslation("tree");
  const first = found.tasks[0]!.task;
  const { word, tone } = useTaskLook(first);
  const shown = found.count > 1 ? t("awaitedCount", { replace: { word, count: found.count } }) : word;
  const body = (close: () => void) => <OrderTipBody items={found.tasks.map(each => asNamedItem(each.task))} onFollow={id => followOrder(close, id)} />;
  return <span className="flex min-w-0 shrink-[0.0001] items-baseline">
    <TimeTip data={{ "data-row-awaited": found.reason }} shown={shown} heading={t("reader:order.tip")} long={shown}
      body={body}
      className={cn("font-medium", tone === "error" ? "text-error" : "text-soft")} />
  </span>;
}

/**
 * The kind of what waits on the reader, or why it stopped, in a word; a turn's reason is said in full on hover
 * (its title) and in the reader. A stopped row follows its cause word with the responsible AI's mark so line-2
 * text stays aligned across every row.
 */
export function RowKindWord({ task }: { task: Task }) {
  if (task.rowFacts.kind?.kind !== "stopped") return <KindWord task={task} />;
  return <><KindWord task={task} /><StoppedAgent task={task} /></>;
}

function StoppedAgent({ task }: { task: Task }) {
  const people = usePeopleStatusFor(task.id);
  const owner = crewOf(task.id, people).responsible;
  return owner ? <CapCentred className="flex-none"><AgentMark name={owner.profileKey} label className="size-[1em]" /></CapCentred> : null;
}

function KindWord({ task }: { task: Task }) {
  const { t } = useTranslation("tree");
  const { t: ut } = useTranslation("ui");
  const kind = taskSetup(task) === "aside" ? { kind: "question" as const } : task.rowFacts.kind;
  if (!kind) return null;
  if (kind.kind === "stopped" && kind.errorCause) return <CauseWord cause={kind.errorCause} />;
  if (kind.kind === "question" && task.state === "error") return <span data-row-kind="question" className="flex min-w-0 gap-x-1">
    <span className="text-error">{ut("state.error")}</span><span className="text-turn">{ut("turn.question")}</span>
  </span>;
  const [word, long] = (() => {
    switch (kind.kind) {
      case "question": return [ut("turn.question")];
      case "review": return [t("row.review")];
      case "followup": return [t(`status.turn.${turnReasonKey(kind.turn)}`), turnSentence(kind.turn, ut)];
      case "stopped": return [failureWord(kind.failure, t)];
    }
  })();
  return <span data-row-kind={kind.kind} title={long} className="min-w-0 shrink-[0.0001] truncate">{word}</span>;
}

/** A stopped run's recognized cause (a usage limit, a busy model) by its name; hover says it in full, with when a limit lifts. */
function CauseWord({ cause }: { cause: ErrorCause }) {
  const { t, i18n } = useTranslation("ui");
  const title = useClockValue(now => causeSentence(cause, t, now, i18n.language));
  const name = t(`tree:status.cause.${runCauseKey[cause.cause]}`);
  // A limit still in force says when it lifts, shortly ("11/29 10:00"), so the list alone tells whether to wait. The
  // name gives way with "…" on a narrow row; the time does not, as it is what the row is read for.
  const until = useClockValue(now => {
    const at = resetDisplayMinute(cause.resetsAt ?? null, now);
    return at === null ? null : formatNoticeTime(new Date(at).toISOString(), i18n.language, new Date(now));
  });
  return <span data-row-kind="stopped" data-row-cause={cause.cause} title={title}
    className="flex min-w-0 shrink-[0.0001] items-baseline gap-x-1">
    <span className="min-w-0 truncate">{name}</span>
    {until && <span data-row-until className="flex-none whitespace-nowrap">{t("tree:status.causeUntil", { when: until })}</span>}
  </span>;
}

/** A stopped run's reason in a word or two; the reader's history says it in full. */
function failureWord(failure: string, t: T): string {
  switch (failure) {
    case "conversation_busy": return t("tree:status.failure.conversationBusy");
    case "exit": return t("tree:status.failure.exit");
    case "launch": return t("tree:status.failure.launch");
    case "manager_lost": return t("tree:status.failure.managerLost");
    case "output": return t("tree:status.failure.output");
    case "no_report": return t("tree:status.failure.noReport");
    case "stopped": return t("tree:status.failure.stopped");
    case "timeout": return t("tree:status.failure.timeout");
    default: return t("tree:status.failure.unknown");
  }
}

function warningWord(warning: Task['rowFacts']['warning'], t: T): string {
  return warning === null || warning === 'unknown' ? t('tree:status.unclear') : failureWord(warning, t);
}
