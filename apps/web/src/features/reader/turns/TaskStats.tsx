import { memo, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { totalTokenCounters as sum, type TaskRunStats } from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { ReadFailure, ReadNote } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { Rising } from "@/components/ui/rising";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { usePeopleFor, useTaskIndexFor, useWorkspaceInfo } from "@/data/queries";
import { taskWorkTime, workTimeMs } from "@/domain/usage";
import { workTimeWords } from "@/domain/work-time-words";
import { useConnection } from "@/data/connection";
import { useOfflineShown } from "@/data/reach";
import { useFadeIn } from "@/lib/motion";
import { useNow } from "@/state/clock";
import { turnResources, useKeptUp } from "@/data/turns";
import { agentModelName } from "@/domain/agent-label";
import { tokenText } from "@/domain/tokens";
import { keepPressedRow } from "../reading-position";
import { Seg } from "@/features/analysis/parts";
import { Icon } from "@/components/ui/icon";
import { useTaskMarks } from "./task-facts";
import { UseMark, useTurnWords } from "./turn-words";

const calls = (list: readonly { calls: number }[]) => list.reduce((total, each) => total + each.calls, 0);

/**
 * The Task's Stats page: its figures over its ended Runs, by model, by kind of token, by skill and by MCP, for the Task
 * alone or with the Tasks under it, each read again for the version History says they are of. The Tasks under it are
 * read only when asked for.
 */
export function TaskStats({ taskId }: { taskId: string }) {
  const { t } = useTurnWords();
  const root = useWorkspaceInfo(info => info.root);
  const { self, subtree } = useTaskMarks(taskId);
  const [below, setBelow] = useState(false);
  const ready = self !== undefined, opened = below && subtree !== undefined;
  const own = useQuery({ ...turnResources.stats(root, taskId, "self", self ?? ""), enabled: ready });
  const all = useQuery({ ...turnResources.stats(root, taskId, "subtree", subtree ?? ""), enabled: opened });
  useKeptUp(own, own.data?.of, self, ready);
  useKeptUp(all, all.data?.of, subtree, opened);
  const offline = useOfflineShown(), box = useRef<HTMLDivElement>(null);
  useFadeIn(box, !own.data);
  // Asked again it stays, its press turning: what is under it does not move.
  if (own.errorUpdateCount && !own.data) return <ReadFailure error={own.error ?? undefined} what={t("turns.stats.unread")} retry={() => own.refetch()} />;
  const line = own.data?.stats;
  // History holds no turn of the Task: no Run of it has ended.
  if (!line) return !ready ? <Message tone="empty" size="line" title={t("turns.stats.none")} />
    : offline ? <ReadNote kind="absent" /> : <RegionSkeleton shape="stats" />;
  // The other choice's figures stand, faded, until its own are read.
  const waiting = below && !all.data, shown = below ? all.data?.stats ?? line : line;
  return <div ref={box} data-run-stats className="pb-6">
    <Seg label={t("turns.stats.title")} value={below ? "subtree" : "self"} onChange={next => setBelow(next === "subtree")} items={[["self", t("turns.stats.self")], ["subtree", t("turns.stats.subtree")]]} />
    {waiting && all.isError ? <ReadFailure className="mt-3" error={all.error} what={t("turns.stats.unread")} retry={() => all.refetch()} />
      : <div aria-busy={waiting || undefined} className={`transition-opacity duration-(--motion-base) ${waiting ? "opacity-40" : ""}`}>
        {shown.runs ? <Figures key={String(below && !waiting)} stats={shown} taskId={taskId} below={below && !waiting} />
          : <Message tone="empty" size="line" className="mt-4" title={t("turns.stats.none")} />}</div>}
  </div>;
}

/** Which rows the opened figures have: the box grows or shrinks to them as they change. */
const modelKey = (model: TaskRunStats["models"][number]) => `${model.role}${model.agent}${model.modelId}${model.effort}`;
const rowsIn = (stats: TaskRunStats) => [...stats.models.map(modelKey).sort(), ...stats.skills.map(each => each.name).sort(), ...stats.mcp.map(each => each.name).sort(), stats.tokensUnknown > 0, stats.usesUnknown > 0].join();
const Tokens = ({ value }: { value: number }) => <Rising value={value} say={tokenText} />;

/** A Task's work time as its row in the list says it, from the same facts: the Runs that ended, and the time still passing of those that go on. `ended` stands in for a Task the list does not hold. */
function Worked({ taskId, ended, below = false }: { taskId: string; ended: number; below?: boolean }) {
  const { t } = useTranslation("tree");
  const index = useTaskIndexFor(taskId), people = usePeopleFor(taskId, true), ticking = useNow();
  // Out of reach it stands at what was last received, as the row's does.
  const offline = useOfflineShown(), receivedAt = useConnection(state => offline ? state.lastReceivedAt : null);
  const now = offline ? receivedAt ?? 0 : ticking;
  const time = useMemo(() => {
    const { own, subtree } = taskWorkTime(taskId, index, people.runsByTask), time = below ? subtree : own;
    return index.byId.get(taskId)?.usage ? time : { ...time, doneMs: ended };
  }, [taskId, index, people, ended, below]);
  return workTimeWords(workTimeMs(time, now), t);
}

const Figures = memo(function Figures({ stats, taskId, below }: { stats: TaskRunStats; taskId: string; below: boolean }) {
  const { t } = useTurnWords();
  const models = [...stats.models].sort((a, b) => b.tokens - a.tokens), most = Math.max(1, ...models.map(model => model.tokens));
  const notes = [stats.tokensUnknown > 0 && t("turns.stats.tokensUnknown", { count: stats.tokensUnknown }), stats.usesUnknown > 0 && t("turns.stats.usesUnknown", { count: stats.usesUnknown })].filter(note => note !== false);
  return <div className="mt-4">
    {/* The whole first and largest: what the task took, read before what it is made of. */}
    <div data-stats-total><dl className="m-0 flex flex-wrap gap-x-10 gap-y-3">
      <div className="min-w-0 max-w-full"><dt className="text-sm text-soft">{t("turns.columns.time")}</dt><dd className={LEAD}><Worked taskId={taskId} ended={stats.ms} below={below} /></dd></div>
      <div className="min-w-0 max-w-full"><dt className="text-sm text-soft">{t("turns.columns.tokens")}</dt><dd className={LEAD}><Tokens value={sum(stats.tokens)} /></dd></div>
    </dl>
    <p className="m-0 mt-1 text-sm text-soft tabular-nums"><Rising value={stats.runs} say={count => t("turns.stats.runsTimes", { count })} /></p></div>
    <section className="mt-8"><h3 className={`${TITLE} mb-1`}>{t("turns.stats.models")}</h3>
      <ul className="m-0 list-none p-0">{models.map(model => <ModelLine key={modelKey(model)} model={model} most={most} />)}</ul></section>
    {/* Side by side only where the pane is wide enough for both lists' names. */}
    {(stats.skills.length > 0 || stats.mcp.length > 0) && <div className="@container/uses"><div className={`grid gap-x-10 ${stats.skills.length && stats.mcp.length ? "@2xl/uses:grid-cols-2" : ""}`}><UseList kind="skill" list={stats.skills} /><UseList kind="mcp" list={stats.mcp} /></div></div>}
    {/* How the tokens divide is for those who look into them: after what was used. */}
    <TokenParts tokens={stats.tokens} />
    {/* One note a line: no language's way of running sentences together is assumed. */}
    <div className="mt-8 flex flex-col gap-0.5 text-xs text-muted">{[t("turns.stats.ended"), ...notes].map(note => <p key={note} className="m-0">{note}</p>)}</div></div>;
});

const LEAD = "m-0 break-words text-display font-semibold text-ink tabular-nums";
const NUMBER = "text-right whitespace-nowrap tabular-nums";
/** What a figure is, for a reader that does not see the column it stands in. */
function Said({ of }: { of: "time" | "tokens" }) {
  const { t } = useTurnWords();
  return <span className="sr-only">{t(`turns.columns.${of}`)} </span>;
}
const TITLE = "m-0 min-w-0 text-md font-semibold text-ink", MINOR = "m-0 min-w-0 text-sm font-semibold text-soft";
/** A share of the most, as the bars beside names say it. */
const Share = ({ of, most, className = "h-1" }: { of: number; most: number; className?: string }) => <span aria-hidden className={`block overflow-hidden rounded-full bg-rule ${className}`}><i className="block h-full rounded-full bg-option-param opacity-60" style={{ width: `${of ? Math.max(1, of / most * 100) : 0}%` }} /></span>;

function ModelLine({ model, most }: { model: TaskRunStats["models"][number]; most: number }) {
  const { t } = useTurnWords(), { t: tree } = useTranslation("tree");
  const [open, setOpen] = useState(false), first = model.words[0];
  const role = t(`reportFeed.row.party.${model.role === "owner" ? "self" : model.role === "child" ? "child" : "member"}`);
  const inside = <span className="flex w-full flex-col gap-1">
    <span className="flex items-baseline gap-3"><span className="min-w-0 flex-1 truncate font-medium text-ink">{agentModelName(model.modelId, model.effort, model.agent).full}</span>
      <span className={`${NUMBER} font-semibold text-ink`}><Said of="tokens" /><Tokens value={model.tokens} /></span>
      <span className="flex h-lh w-3 flex-none items-center justify-end">{first && <Icon name="right" className={`size-3 transition-transform duration-(--motion-base) ${open ? "rotate-90 text-ink" : "text-muted"}`} />}</span></span>
    <span className="flex items-baseline gap-3 pr-6 text-sm text-soft"><span className="min-w-0 flex-1 truncate">{t("turns.stats.roleRuns", { role, count: model.runs })}</span><span className={NUMBER}><Said of="time" />{workTimeWords(model.ms, tree)}</span></span>
    <span className="mt-1 pr-6"><Share of={model.tokens} most={most} className="h-0.5" /></span></span>;
  const row = "flex w-full py-3 text-left";
  return <li className="border-t border-rule first:border-t-0">{first ? <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); setOpen(!open); }} className={`group/row ${row} hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11`}>{inside}</button> : <div className={row}>{inside}</div>}
    {first && <DisclosureBody open={open}><div className="pr-6 pb-3 text-sm text-row-words"><p className="m-0 mb-1 text-soft tabular-nums">{t("turns.stats.outputOf", { tokens: tokenText(model.output) })}</p>
      <ul className="m-0 flex list-disc flex-col gap-1 pl-4 marker:text-soft">{model.words.map((words, at) => <li key={at}>{words}</li>)}</ul></div></DisclosureBody>}</li>;
}

/** What the tokens are, from the dearest kind to the least, deeper as it is dearer. */
const PARTS = [["output", 100], ["input", 82], ["cacheWrite", 64], ["cacheRead", 46]] as const;
const partColor = (depth: number) => `color-mix(in oklab, var(--option-param) ${depth}%, var(--lit))`;
function TokenParts({ tokens }: { tokens: TaskRunStats["tokens"] }) {
  const { t } = useTurnWords(), total = sum(tokens);
  if (!total) return null;
  // As wide as one list of uses at most: a wide pane does not part its names from their figures.
  return <section className="mt-8 max-w-md"><h3 className={`${MINOR} mb-2`}>{t("turns.stats.parts")}</h3>
    <div aria-hidden className="mb-2.5 flex h-1.5 gap-px overflow-hidden rounded-full">{PARTS.map(([kind, depth]) => tokens[kind] > 0 && <i key={kind} className="min-w-[3px]" style={{ flexGrow: tokens[kind], flexBasis: 0, background: partColor(depth) }} />)}</div>
    <dl className="m-0 flex flex-col gap-1 text-sm">{PARTS.map(([kind, depth]) => <div key={kind} className="flex items-center gap-2"><i aria-hidden className="size-2 flex-none rounded-xs" style={{ background: partColor(depth) }} /><dt className="min-w-0 flex-1 text-soft">{t(`turns.stats.${kind}`)}</dt>
      <dd className="m-0 grid grid-cols-[4rem_3.25rem] text-right tabular-nums"><span className="text-soft"><Tokens value={tokens[kind]} /></span><span className="text-muted">{percentOf(tokens[kind], total)}</span></dd></div>)}</dl></section>;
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
  return <section className="mt-8 text-sm"><h3 className={`${MINOR} mb-2 flex items-center gap-1`}><UseMark kind={kind} />{kind === "skill" ? t("turns.skills") : "MCP"}<span className="pl-1.5 font-normal tabular-nums text-muted">{t("turns.stats.times", { count: calls(list) })}</span></h3>
    <div><ul className="m-0 list-none p-0">{(rest ? list.slice(0, SHOWN) : list).map(row)}</ul>
    {rest > 0 && <><DisclosureBody open={whole}><ul className="m-0 list-none p-0">{list.slice(SHOWN).map(row)}</ul></DisclosureBody>
      <button type="button" aria-expanded={whole} onClick={event => { if (whole) keepPressedRow(event.currentTarget); setWhole(!whole); }} className="group/row flex min-h-8 w-full items-center justify-between text-left text-soft hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11">{whole ? t("turns.stats.fewer") : t("turns.stats.more", { count: rest })}<DisclosureChevron open={whole} /></button></>}</div></section>;
}
