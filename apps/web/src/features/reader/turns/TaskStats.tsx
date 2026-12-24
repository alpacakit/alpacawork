import { memo, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { liveWorkTimeMs, totalTokenCounters as sum, type TaskRunStats } from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron, MoreLine } from "@/components/ui/disclosure";
import { ReadFailure, ReadNote } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { Rising } from "@/components/ui/rising";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { workTimeWords } from "@/domain/work-time-words";
import { useConnection } from "@/data/connection";
import { useOfflineShown } from "@/data/reach";
import { useFadeIn } from "@/lib/motion";
import { useNow } from "@/state/clock";
import { runModelLabel } from "@/domain/agent-label";
import { AgentLabel } from "@/features/people/AgentLabel";
import { tokenText } from "@/domain/tokens";
import { keepPressedRow } from "../reading-position";
import { Seg } from "@/components/ui/tabs";
import { useTaskRunStats } from "./task-facts";
import { UseMark } from "@/components/ui/use-mark";
import { useTurnWords } from "./turn-words";
import { checkTimes, useTaskTurnChecks, type CheckTime } from "./turn-checks";
import { TurnTag } from "./TurnTag";

const calls = (list: readonly { calls: number }[]) => list.reduce((total, each) => total + each.calls, 0);

/**
 * The Task's Stats page: its figures over its witnessed Runs, by kind of token, by model, by skill and by MCP, for the
 * Task alone or with the Tasks under it, each read again for the version History says they are of. The Tasks under it
 * are read only when asked for.
 */
export function TaskStats({ taskId }: { taskId: string }) {
  const { t } = useTurnWords();
  const [below, setBelow] = useState(false);
  const { query: own, ready } = useTaskRunStats(taskId, "self");
  const { query: all } = useTaskRunStats(taskId, "subtree", below);
  const offline = useOfflineShown(), box = useRef<HTMLDivElement>(null);
  useFadeIn(box, !own.data);
  // Asked again it stays, its press turning: what is under it does not move.
  if (own.errorUpdateCount && !own.data) return <ReadFailure error={own.error ?? undefined} what={t("turns.stats.unread")} retry={() => own.refetch()} />;
  const line = own.data?.stats;
  // History holds no witnessed Run of the Task yet.
  if (!line) return !ready ? <Message tone="empty" size="line" title={t("turns.stats.none")} />
    : offline ? <ReadNote kind="absent" /> : <RegionSkeleton shape="stats" />;
  // The other choice's figures stand, faded, until its own are read.
  const waiting = below && !all.data, shown = below ? all.data?.stats ?? line : line;
  return <div ref={box} data-run-stats className="flex flex-col gap-4 pb-6">
    <div><Seg label={t("turns.stats.title")} value={below ? "subtree" : "self"} onChange={next => setBelow(next === "subtree")} items={[["self", t("turns.stats.self")], ["subtree", t("turns.stats.subtree")]]} /></div>
    {waiting && all.isError ? <ReadFailure error={all.error} what={t("turns.stats.unread")} retry={() => all.refetch()} />
      : <div aria-busy={waiting || undefined} className={`transition-opacity duration-(--motion-base) ${waiting ? "opacity-40" : ""}`}>
        {shown.runs ? <Figures key={String(below && !waiting)} stats={shown} checksOf={below && !waiting ? undefined : taskId} />
          : <Message tone="empty" size="line" title={t("turns.stats.none")} />}</div>}
  </div>;
}

type ModelRow = TaskRunStats["models"][number];
const modelOf = (model: ModelRow) => `${model.agent}${model.modelId}${model.effort}`;
const modelKey = (model: ModelRow) => model.role + modelOf(model);
const Tokens = ({ value }: { value: number }) => <Rising value={value} say={tokenText} />;

/** How many models the Overview names. */
const MODELS_AT_REST = 2;
/** The models the tokens went to, the most first, whoever ran them; one that ran alone needs no share. */
export function ModelShares({ models }: { models: TaskRunStats["models"] }) {
  const byModel = new Map<string, { model: ModelRow; tokens: number | null }>();
  for (const model of models) {
    const key = modelOf(model), held = byModel.get(key)?.tokens ?? null;
    byModel.set(key, { model, tokens: model.tokens === null ? held : (held ?? 0) + model.tokens });
  }
  const rows = [...byModel].sort(([, a], [, b]) => (b.tokens ?? 0) - (a.tokens ?? 0)).slice(0, MODELS_AT_REST);
  const alone = byModel.size === 1;
  return <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">{rows.map(([key, { model, tokens }]) =>
    <li key={key} className="flex items-baseline gap-3 text-sm">
      <span className="min-w-0 flex-1"><AgentLabel label={runModelLabel(model)} agent={model.agent} /></span>
      {!alone && <span className="text-soft tabular-nums"><Said of="tokens" />{tokens !== null ? <Tokens value={tokens} /> : "–"}</span>}
    </li>)}</ul>;
}

/** Work time from the stats record's ended total plus any still-running start timestamps, ticking only while live. */
export function LiveWorkTime({ ms, runningSince }: { ms: number; runningSince: readonly number[] }) {
  const { t } = useTranslation("tree");
  if (!runningSince.length) return <>{workTimeWords(ms, t)}</>;
  return <TickingWorkTime ms={ms} runningSince={runningSince} />;
}

function TickingWorkTime({ ms, runningSince }: { ms: number; runningSince: readonly number[] }) {
  const { t } = useTranslation("tree");
  const ticking = useNow();
  // Out of reach it stands at what was last received, as the list row's clock does.
  const offline = useOfflineShown(), receivedAt = useConnection(state => offline ? state.lastReceivedAt : null);
  const now = offline ? receivedAt ?? 0 : ticking;
  return <>{workTimeWords(liveWorkTimeMs(ms, runningSince, now), t)}</>;
}

/** `checksOf`: the Task whose check times stand among the figures. Checks of the Tasks under it are not added up. */
const Figures = memo(function Figures({ stats, checksOf }: { stats: TaskRunStats; checksOf?: string }) {
  const { t } = useTurnWords();
  const { t: tu } = useTranslation("ui");
  const { models } = stats;
  const most = Math.max(1, ...models.map(model => model.tokens ?? 0));
  const live = stats.runningSince.length;
  const notes = [stats.tokensUnknown > 0 && t("turns.stats.tokensUnknown", { count: stats.tokensUnknown }), stats.usesUnknown > 0 && t("turns.stats.usesUnknown", { count: stats.usesUnknown })].filter(note => note !== false);
  const hasUses = stats.skills.length > 0 || stats.mcp.length > 0;
  return <div className="@container/stats"><div className="flex flex-col gap-6">
    <div className="grid gap-6 @3xl/stats:grid-cols-2 @3xl/stats:items-start">
    {/* The whole first and largest: what the task took, read before what it is made of. */}
    <div data-stats-total className="flex flex-col gap-1"><dl className="m-0 flex flex-wrap gap-x-8 gap-y-3">
      <div className="min-w-0 max-w-full"><dt className="text-sm text-soft">{t("turns.columns.time")}</dt><dd className={LEAD}><LiveWorkTime ms={stats.ms} runningSince={stats.runningSince} /></dd></div>
      <div className="min-w-0 max-w-full"><dt className="text-sm text-soft">{t("turns.columns.tokens")}</dt><dd className={LEAD}>
        {stats.tokens !== null ? <Tokens value={sum(stats.tokens)} /> : <span className="text-lg font-medium text-soft">{tu("inbox.widgets.noRecord")}</span>}
      </dd></div>
    </dl>
    <p className="m-0 text-sm text-soft tabular-nums"><Rising value={stats.runs} say={count => live > 0 ? t("turns.stats.runsTimesLive", { count, live }) : t("turns.stats.runsTimes", { count })} /></p></div>
    {/* Token composition sits right with the totals so the reader sees how the headline token number divides before reading per-model rows. */}
    <TokenParts tokens={stats.tokens} />
    </div>
    {checksOf && <CheckTimes taskId={checksOf} />}
    <section data-stats-models className="flex flex-col gap-1"><h3 className={HEADING}>{t("turns.stats.models")}</h3>
      <ul className="m-0 list-none p-0">{models.map(model => <ModelLine key={modelKey(model)} model={model} most={most} />)}</ul></section>
    {hasUses && <div className="grid gap-x-8 gap-y-6 @2xl/stats:grid-cols-2"><UseList kind="skill" list={stats.skills} /><UseList kind="mcp" list={stats.mcp} /></div>}
    {/* One note a line: no language's way of running sentences together is assumed. */}
    <div className="flex flex-col gap-0.5 text-xs text-muted">{[t("turns.stats.ended"), ...notes].map(note => <p key={note} className="m-0">{note}</p>)}</div></div></div>;
});

const LEAD = "m-0 break-words text-display font-semibold text-ink tabular-nums";
const NUMBER = "text-right whitespace-nowrap tabular-nums";
/** What a figure is, for a reader that does not see the column it stands in. */
function Said({ of }: { of: "time" | "tokens" }) {
  const { t } = useTurnWords();
  return <span className="sr-only">{t(`turns.columns.${of}`)} </span>;
}
const HEADING = "m-0 min-w-0 text-sm font-semibold text-ink";
/** A share of the most, as the bars beside names say it. */
const Share = ({ of, most, className = "h-1" }: { of: number; most: number; className?: string }) => <span aria-hidden className={`block overflow-hidden rounded-full bg-line ${className}`}><i className="block h-full rounded-full" style={{ width: `${of ? Math.max(1, of / most * 100) : 0}%`, background: "var(--stats-share)" }} /></span>;

function roleLabel(role: TaskRunStats["models"][number]["role"], t: ReturnType<typeof useTurnWords>["t"]): string {
  if (role === "owner") return t("reportFeed.row.party.self");
  if (role === "child") return t("reportFeed.row.party.child");
  if (role === "childMember") return t("turns.stats.role.childMember");
  return t("reportFeed.row.party.member");
}

/** A row's name, figure and mark over its facts and its share; one line, each in its column, where the page has room. */
const ROW = "grid w-full grid-cols-[minmax(0,1fr)_auto_--spacing(3)] items-baseline gap-x-3 gap-y-1";
const MODEL_ROW = `${ROW} @3xl/stats:grid-cols-[minmax(0,3fr)_minmax(0,4fr)_minmax(0,3fr)_--spacing(24)_--spacing(16)_--spacing(3)]`;
const CHECK_ROW = `${ROW} @3xl/stats:grid-cols-[minmax(0,3.5fr)_minmax(0,2fr)_--spacing(24)_--spacing(3)]`;
const ROW_SHARE = "col-span-2 mt-1 @3xl/stats:col-span-1 @3xl/stats:row-start-1 @3xl/stats:mt-0 @3xl/stats:self-center";

/** A figure's row, pressed to open what it is made of; without `open` it has nothing more to say. */
function StatsRow({ open, onToggle, children }: { open?: boolean; onToggle: () => void; children: ReactNode }) {
  const row = "flex w-full py-3 text-left @3xl/stats:py-2";
  return open === undefined ? <div className={row}>{children}</div>
    : <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); onToggle(); }} className={`group/row ${row} focus-inset hover:bg-hover narrow:min-h-11`}>{children}</button>;
}

function ModelLine({ model, most }: { model: TaskRunStats["models"][number]; most: number }) {
  const { t } = useTurnWords();
  const [open, setOpen] = useState(false), first = model.words[0];
  const role = roleLabel(model.role, t);
  const live = model.runningSince.length;
  const inside = <span className={MODEL_ROW}>
    <span className="min-w-0"><AgentLabel label={runModelLabel(model)} agent={model.agent} className="font-medium text-ink" /></span>
    <span className={`${NUMBER} font-semibold text-ink @3xl/stats:col-start-5`}><Said of="tokens" />{model.tokens !== null ? <Tokens value={model.tokens} /> : <span className="font-normal text-muted">–</span>}</span>
    <span className="flex h-lh items-center justify-end @3xl/stats:col-start-6">{first && <DisclosureChevron open={open} />}</span>
    <span className="col-start-1 min-w-0 truncate text-sm text-soft @3xl/stats:col-start-2 @3xl/stats:row-start-1">{live > 0 ? t("turns.stats.roleRunsLive", { role, count: model.runs, live }) : t("turns.stats.roleRuns", { role, count: model.runs })}</span>
    <span className={`${NUMBER} text-sm text-soft @3xl/stats:col-start-4 @3xl/stats:row-start-1`}><Said of="time" /><LiveWorkTime ms={model.ms} runningSince={model.runningSince} /></span>
    <span className={`${ROW_SHARE} @3xl/stats:col-start-3`}><Share of={model.tokens ?? 0} most={most} className="h-0.5 @3xl/stats:h-1" /></span></span>;
  return <li className="border-t border-line first:border-t-0"><StatsRow open={first ? open : undefined} onToggle={() => setOpen(!open)}>{inside}</StatsRow>
    {first && <DisclosureBody open={open}><div className="flex flex-col gap-1 pr-6 pb-3 text-sm text-row-words">{model.output !== null && <p className="m-0 text-soft tabular-nums">{t("turns.stats.outputOf", { tokens: tokenText(model.output) })}</p>}
      <ul className="m-0 flex list-disc flex-col gap-1 pl-4 marker:text-soft">{model.words.map((words, at) => <li key={at}>{words}</li>)}</ul></div></DisclosureBody>}</li>;
}

/** How many checks without a recorded time are named before the rest are only counted. */
const NAMED = 3;
/** How long the Task's checks took, by check and longest first. Nothing while no check has a recorded time. */
function CheckTimes({ taskId }: { taskId: string }) {
  const { t, length } = useTurnWords();
  const { checklist, turns, failure, retry } = useTaskTurnChecks(taskId);
  const [whole, setWhole] = useState(false);
  const times = useMemo(() => checklist ? checkTimes(checklist, turns) : null, [checklist, turns]);
  if (!times) return failure ? <ReadFailure error={failure} what={t("turns.checklist.unread")} retry={retry} /> : null;
  const { checks, unrecorded } = times, rest = checks.length > SHOWN + 1 ? checks.length - SHOWN : 0;
  const row = (check: CheckTime) => <CheckTimeLine key={check.item.id} check={check} most={checks[0]!.ms} />;
  return <section data-stats-checks className="flex flex-col gap-1">
    <h3 className={`${HEADING} flex items-baseline gap-3 pr-6`}><span className="min-w-0 flex-1">{t("turns.checklist.took")}</span><span className={NUMBER}>{length(times.total)}</span></h3>
    <div><ul className="m-0 list-none p-0">{(rest ? checks.slice(0, SHOWN) : checks).map(row)}</ul>
      {rest > 0 && <><DisclosureBody open={whole}><ul className="m-0 list-none border-t border-line p-0">{checks.slice(SHOWN).map(row)}</ul></DisclosureBody>
        <MoreLine open={whole} onClick={event => { if (whole) keepPressedRow(event.currentTarget); setWhole(!whole); }}
          label={whole ? t("turns.stats.fewer") : t("turns.stats.more", { count: rest })} /></>}</div>
    {unrecorded.length > 0 && <p className="m-0 break-words text-xs text-soft">{t("turns.stats.checksUnrecorded")}
      {unrecorded.slice(0, NAMED).map(item => <span key={item.id} className="me-2"><span className="font-mono">{item.id}</span> {item.text}</span>)}
      {unrecorded.length > NAMED && t("turns.stats.more", { count: unrecorded.length - NAMED })}</p>}
  </section>;
}

function CheckTimeLine({ check: { item, ms, turns, earlierMs }, most }: { check: CheckTime; most: number }) {
  const { t, length } = useTurnWords();
  const [open, setOpen] = useState(false);
  const parts = turns.length + (earlierMs > 0 ? 1 : 0) > 1;
  const inside = <span className={CHECK_ROW}>
    <span className="min-w-0 break-words text-sm font-medium text-ink"><span className="font-mono text-xs font-normal text-soft">{item.id}</span> {item.text}</span>
    <span className={`${NUMBER} font-semibold text-ink @3xl/stats:col-start-3`}>{length(ms)}</span>
    <span className="flex h-lh items-center justify-end @3xl/stats:col-start-4">{parts && <DisclosureChevron open={open} />}</span>
    <span className={`${ROW_SHARE} @3xl/stats:col-start-2`}><Share of={ms} most={most} className="h-0.5 @3xl/stats:h-1" /></span></span>;
  const part = (key: string | number, name: ReactNode, took: number) => <li key={key} className="flex items-center gap-2"><span className="flex min-w-0 flex-1">{name}</span><span className={NUMBER}>{length(took)}</span></li>;
  return <li data-stats-check={item.id} className="border-t border-line first:border-t-0"><StatsRow open={parts ? open : undefined} onToggle={() => setOpen(!open)}>{inside}</StatsRow>
    {parts && <DisclosureBody open={open}><ul className="m-0 flex list-none flex-col gap-1.5 p-0 pr-6 pb-3 text-sm text-soft">
      {turns.map(turn => part(turn.number, <TurnTag n={turn.number} />, turn.ms))}
      {earlierMs > 0 && part("earlier", t("turns.checklist.turnView.olderTurns"), earlierMs)}</ul></DisclosureBody>}</li>;
}

/** What the tokens are, from the dearest kind to the least, deeper as it is dearer. */
const PARTS = [
  ["output", "var(--stats-part-output)"],
  ["input", "var(--stats-part-input)"],
  ["cacheWrite", "var(--stats-part-cache-write)"],
  ["cacheRead", "var(--stats-part-cache-read)"],
] as const;
function TokenParts({ tokens }: { tokens: TaskRunStats["tokens"] }) {
  const { t } = useTurnWords();
  if (!tokens) return null;
  const total = sum(tokens);
  if (!total) return null;
  return <section data-stats-token-parts className="frame-box-3 frame-lined flex flex-col gap-2 border-line bg-well"><h3 className={HEADING}>{t("turns.stats.parts")}</h3>
    <div aria-hidden className="flex h-1.5 gap-px overflow-hidden rounded-full bg-line">{PARTS.map(([kind, color]) => tokens[kind] > 0 && <i key={kind} className="min-w-[3px]" style={{ flexGrow: tokens[kind], flexBasis: 0, background: color }} />)}</div>
    <dl className="m-0 grid grid-cols-[minmax(0,1fr)_max-content_max-content] items-baseline gap-x-2 gap-y-1 text-sm">
      {PARTS.map(([kind, color]) => <div key={kind} className="col-span-full grid grid-cols-subgrid items-baseline">
        <dt className="flex min-w-0 items-baseline gap-2 text-soft">
          <i aria-hidden className="size-2 flex-none self-center rounded-mark" style={{ background: color }} />
          <span className="min-w-0 [word-break:auto-phrase]">{t(`turns.stats.${kind}`)}</span>
        </dt>
        <dd className="col-span-2 m-0 grid grid-cols-subgrid text-right tabular-nums">
          <span className="text-ink"><Tokens value={tokens[kind]} /></span>
          <span className="text-muted">{percentOf(tokens[kind], total)}</span>
        </dd>
      </div>)}
    </dl></section>;
}
const percentOf = (part: number, total: number) => { const percent = part / total * 100; return part > 0 && percent < 1 ? "<1%" : `${Math.round(percent)}%`; };

/** A long list shows its first names alone, until it is asked for. */
const SHOWN = 6;
function UseList({ kind, list }: { kind: "skill" | "mcp"; list: TaskRunStats["skills"] }) {
  const { t } = useTurnWords();
  const [whole, setWhole] = useState(false);
  if (!list.length) return null;
  const most = Math.max(1, ...list.map(each => each.calls)), rest = list.length > SHOWN + 1 ? list.length - SHOWN : 0;
  const row = (each: TaskRunStats["skills"][number]) => <li key={each.name} className="grid w-full grid-cols-[minmax(0,1fr)_56px_2rem] items-center gap-3 py-1"><span className="min-w-0 break-words text-ink">{each.name}</span><Share of={each.calls} most={most} /><span className="text-right text-soft tabular-nums"><Rising value={each.calls} /></span></li>;
  return <section className="flex flex-col gap-2 text-sm"><h3 className={`${HEADING} flex items-center gap-1`}><UseMark kind={kind} />{kind === "skill" ? t("turns.skills") : "MCP"}<span className="pl-1.5 font-normal tabular-nums text-muted">{t("turns.stats.times", { count: calls(list) })}</span></h3>
    <div><ul className="m-0 list-none p-0">{(rest ? list.slice(0, SHOWN) : list).map(row)}</ul>
    {rest > 0 && <><DisclosureBody open={whole}><ul className="m-0 list-none p-0">{list.slice(SHOWN).map(row)}</ul></DisclosureBody>
      <MoreLine open={whole} onClick={event => { if (whole) keepPressedRow(event.currentTarget); setWhole(!whole); }}
        label={whole ? t("turns.stats.fewer") : t("turns.stats.more", { count: rest })} /></>}</div></section>;
}
