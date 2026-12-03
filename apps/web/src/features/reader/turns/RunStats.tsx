import { memo, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { totalTokenCounters as sum, type TaskRunStats } from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { ReadFailure, ReadNote } from "@/components/ui/loadable";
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
import { shortModel, UseMark, useTurnWords } from "./turn-words";

const calls = (list: readonly { calls: number }[]) => list.reduce((total, each) => total + each.calls, 0);

/** The line stands in the middle between the tabs' rule and its own: it takes the room the column keeps over its first row. */
const HEAD = "min-h-11 border-b border-rule";
/**
 * The Task's figures at the head of its History: one line, read after the messages in the room kept for it, and opened,
 * by model, by skill and by MCP. The Tasks under it are read only when asked for.
 */
export const RunStats = memo(function RunStats({ taskId, self, subtree, ready: drawn }: { taskId: string; /** The versions History says they are of. */ self: string | undefined; subtree: string | undefined; ready: boolean }) {
  const { t } = useTurnWords();
  const root = useWorkspaceInfo(info => info.root);
  const [open, setOpen] = useState(false), [below, setBelow] = useState(false);
  const ready = drawn && self !== undefined, opened = ready && open && below;
  const own = useQuery({ ...turnResources.stats(root, taskId, "self", self ?? ""), enabled: ready });
  const all = useQuery({ ...turnResources.stats(root, taskId, "subtree", subtree ?? ""), enabled: opened });
  useKeptUp(own, own.data?.of, self, ready);
  useKeptUp(all, all.data?.of, subtree, opened);
  const offline = useOfflineShown(), box = useRef<HTMLDivElement>(null);
  useFadeIn(box, !own.data);
  // Asked again it stays, its press turning: what is under it does not move.
  if (own.errorUpdateCount && !own.data) return <div className={`${HEAD} flex items-center py-1.5`}><ReadFailure className="flex-1" error={own.error ?? undefined} what={t("turns.stats.unread")} retry={() => own.refetch()} /></div>;
  const line = own.data?.stats;
  if (!line || !line.runs) return line ? null : <div ref={box} className={HEAD}>{offline ? <ReadNote kind="absent" /> : ready && <RegionSkeleton shape="figures" />}</div>;
  // The other choice's figures stand, faded, until its own are read: the box keeps its height.
  const owner = line.models.find(model => model.role === "owner"), waiting = below && !all.data, shown = below ? all.data?.stats ?? line : line;
  return <div ref={box} data-run-stats>
    <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); setOpen(!open); }} className="group/row flex min-h-11 w-full min-w-0 items-center gap-2 border-b border-rule text-left text-xs text-soft hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink">
      <span className="cap-box flex-none font-semibold text-ink">{t("turns.stats.title")}</span><span className="cap-box whitespace-nowrap tabular-nums text-ink"><Worked taskId={taskId} ended={line.ms} /></span><span className="cap-box whitespace-nowrap tabular-nums text-ink"><Rising value={sum(line.tokens)} say={value => t("turns.stats.tokens", { tokens: tokenText(value) })} /></span>
      <span className="cap-truncate min-w-0">{owner && `${t("reportFeed.row.party.self")} ${shortModel(owner.modelId ?? owner.agent)}`}</span>
      <span className="ml-auto flex flex-none items-center gap-2"><span className="flex items-center gap-1"><UseMark kind="skill" /><span className="cap-box narrow:hidden">{t("turns.skills")}</span><span className="cap-box tabular-nums text-ink"><Rising value={calls(line.skills)} /></span></span>
        <span className="flex items-center gap-1"><UseMark kind="mcp" /><span className="cap-box narrow:hidden">MCP</span><span className="cap-box tabular-nums text-ink"><Rising value={calls(line.mcp)} /></span></span>
        <DisclosureChevron open={open} /></span></button>
    <DisclosureBody open={open} swap={`${waiting ? "wait" : below ? "subtree" : "self"} ${rowsIn(shown)}`}><div className="border-b border-rule py-3 text-xs">
      <Seg className="[&_button]:text-sm" label={t("turns.stats.title")} value={below ? "subtree" : "self"} onChange={next => setBelow(next === "subtree")} items={[["self", t("turns.stats.self")], ["subtree", t("turns.stats.subtree")]]} />
      {waiting && all.isError ? <ReadFailure className="mt-3" error={all.error} what={t("turns.stats.unread")} retry={() => all.refetch()} /> : <div aria-busy={waiting || undefined} className={`transition-opacity duration-(--motion-base) ${waiting ? "opacity-40" : ""}`}><Figures key={String(below && !waiting)} stats={shown} taskId={taskId} below={below && !waiting} /></div>}
    </div></DisclosureBody></div>;
});

/** Which rows the opened figures have: the box grows or shrinks to them as they change. */
const modelKey = (model: TaskRunStats["models"][number]) => `${model.role}${model.agent}${model.modelId}${model.effort}`;
const rowsIn = (stats: TaskRunStats) => [...stats.models.map(model => modelKey(model) + model.called.map(called => called.modelId).join("+")).sort(), ...stats.skills.map(each => each.name).sort(), ...stats.mcp.map(each => each.name).sort(), stats.tokensUnknown > 0, stats.usesUnknown > 0].join();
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
  const notes = [stats.models.some(model => model.called.length) && t("turns.stats.calledIncluded"), stats.tokensUnknown > 0 && t("turns.stats.tokensUnknown", { count: stats.tokensUnknown }), stats.usesUnknown > 0 && t("turns.stats.usesUnknown", { count: stats.usesUnknown })].filter(Boolean);
  return <div className="mt-3 flex flex-col gap-5">
    <section className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] gap-x-3"><h3 className={`${TITLE} pb-1.5`}>{t("turns.stats.models")}</h3><span aria-hidden className={`${NUMBER} text-soft`}>{t("turns.columns.time")}</span><span aria-hidden className={`${NUMBER} text-soft`}>{t("turns.columns.tokens")}</span><span />
      <ul className={`${ROW} m-0 list-none p-0`}>{models.map(model => <ModelLine key={modelKey(model)} model={model} most={most} />)}
        <li data-stats-total className={`${ROW} items-baseline border-t border-line py-2 font-semibold text-ink`}><span className="min-w-0">{t("turns.stats.total")}<span className="pl-2 font-normal text-soft tabular-nums"><Rising value={stats.runs} say={count => t("turns.stats.runsTimes", { count })} /></span></span>
          <span className={NUMBER}><Said of="time" /><Worked taskId={taskId} ended={stats.ms} below={below} /></span><span className={NUMBER}><Said of="tokens" /><Tokens value={sum(stats.tokens)} /></span></li></ul></section>
    <TokenParts tokens={stats.tokens} />
    {(stats.skills.length > 0 || stats.mcp.length > 0) && <div className={`grid gap-x-6 gap-y-5 narrow:grid-cols-1 ${stats.skills.length && stats.mcp.length ? "grid-cols-2" : ""}`}><UseList kind="skill" list={stats.skills} /><UseList kind="mcp" list={stats.mcp} /></div>}
    <p className="m-0 text-micro text-soft">{[t("turns.stats.ended"), ...notes].join(" ")}</p></div>;
});

/** The figures' columns are as wide as the widest of them, and one over every row (a row is its part of the table's grid). */
const ROW = "col-span-full grid grid-cols-subgrid", NUMBER = "text-right whitespace-nowrap tabular-nums";
/** What a figure is, for a reader that does not see the column it stands in. */
function Said({ of }: { of: "time" | "tokens" }) {
  const { t } = useTurnWords();
  return <span className="sr-only">{t(`turns.columns.${of}`)} </span>;
}
const TITLE = "m-0 min-w-0 text-xs font-semibold text-ink";
/** A share of the most, as the bars beside names say it. */
const Share = ({ of, most }: { of: number; most: number }) => <span aria-hidden className="block h-1 overflow-hidden rounded-full bg-rule"><i className="block h-full rounded-full bg-option-param opacity-60" style={{ width: `${of ? Math.max(1, of / most * 100) : 0}%` }} /></span>;

function ModelLine({ model, most }: { model: TaskRunStats["models"][number]; most: number }) {
  const { t } = useTurnWords(), { t: tree } = useTranslation("tree");
  const [open, setOpen] = useState(false), first = model.words[0];
  const role = t(`reportFeed.row.party.${model.role === "owner" ? "self" : model.role === "child" ? "child" : "member"}`);
  const inside = <><span className="flex min-w-0 flex-wrap items-baseline gap-x-2"><span className="font-semibold text-ink">{agentModelName(model.modelId, model.effort, model.agent).full}</span><span className="whitespace-nowrap text-soft">{t("turns.stats.roleRuns", { role, count: model.runs })}</span></span>
    <span className={`${NUMBER} text-soft`}><Said of="time" />{workTimeWords(model.ms, tree)}</span><span className={`${NUMBER} text-ink`}><Said of="tokens" /><Tokens value={model.tokens} /></span>
    <span className="flex h-4.5 w-3.5 items-center justify-end">{first && <Icon name="right" className={`size-3 transition-transform duration-(--motion-base) ${open ? "rotate-90 text-ink" : "text-muted"}`} />}</span>
    <span className="col-span-3 mt-1.5"><Share of={model.tokens} most={most} /></span>
    {model.called.map(called => <span key={called.modelId} className="col-span-3 mt-1.5 grid grid-cols-subgrid text-soft"><span className="min-w-0 truncate pl-3">{t("turns.stats.calledShare", { model: shortModel(called.modelId) })}</span><span /><span className={NUMBER}><Said of="tokens" /><Tokens value={called.tokens} /></span></span>)}
    {first && !open && <span className="col-span-3 mt-1.5 truncate text-soft">{first}</span>}</>;
  const row = `${ROW} py-2.5 text-left`;
  return <li className={`${ROW} border-t border-rule`}>{first ? <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); setOpen(!open); }} className={`group/row ${row} hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11`}>{inside}</button> : <div className={row}>{inside}</div>}
    {first && <div className="col-span-full"><DisclosureBody open={open}><div className="pr-5.5 pb-2.5 text-row-words"><p className="m-0 mb-1 text-soft tabular-nums">{t("turns.stats.outputOf", { tokens: tokenText(model.output) })}</p>
      <ul className="m-0 flex list-disc flex-col gap-1 pl-4 marker:text-soft">{model.words.map((words, at) => <li key={at}>{words}</li>)}</ul></div></DisclosureBody></div>}</li>;
}

/** What the tokens are, from the dearest kind to the least, deeper as it is dearer. */
const PARTS = [["output", 100], ["input", 82], ["cacheWrite", 64], ["cacheRead", 46]] as const;
const partColor = (depth: number) => `color-mix(in oklab, var(--option-param) ${depth}%, var(--lit))`;
function TokenParts({ tokens }: { tokens: TaskRunStats["tokens"] }) {
  const { t } = useTurnWords(), total = sum(tokens);
  if (!total) return null;
  return <section><h3 className={`${TITLE} mb-2`}>{t("turns.stats.parts")}</h3>
    <div aria-hidden className="mb-2.5 flex h-2 gap-px overflow-hidden rounded-full">{PARTS.map(([kind, depth]) => tokens[kind] > 0 && <i key={kind} className="min-w-[3px]" style={{ flexGrow: tokens[kind], flexBasis: 0, background: partColor(depth) }} />)}</div>
    <dl className="m-0 flex flex-col gap-1.5">{PARTS.map(([kind, depth]) => <div key={kind} className="flex items-center gap-2"><i aria-hidden className="size-2 flex-none rounded-xs" style={{ background: partColor(depth) }} /><dt className="min-w-0 flex-1 text-soft">{t(`turns.stats.${kind}`)}</dt>
      <dd className="m-0 grid grid-cols-[4rem_3.25rem] text-right tabular-nums"><span className="text-ink"><Tokens value={tokens[kind]} /></span><span className="text-soft">{percentOf(tokens[kind], total)}</span></dd></div>)}</dl></section>;
}
const percentOf = (part: number, total: number) => { const percent = part / total * 100; return part > 0 && percent < 1 ? "<1%" : `${Math.round(percent)}%`; };

/** A long list shows its first names alone, until it is asked for. */
const SHOWN = 6;
function UseList({ kind, list }: { kind: "skill" | "mcp"; list: TaskRunStats["skills"] }) {
  const { t } = useTurnWords();
  const [whole, setWhole] = useState(false);
  if (!list.length) return null;
  const most = Math.max(1, ...list.map(each => each.calls)), rest = list.length > SHOWN + 1 ? list.length - SHOWN : 0;
  const row = (each: TaskRunStats["skills"][number]) => <li key={each.name} className="grid w-full grid-cols-[minmax(0,1fr)_72px_2.5rem] items-center gap-2 border-t border-rule py-1.5"><span className="min-w-0 break-words text-ink">{each.name}</span><Share of={each.calls} most={most} /><span className="text-right tabular-nums"><Rising value={each.calls} /></span></li>;
  return <section><h3 className="m-0 mb-1.5 flex items-center gap-1 text-xs font-semibold text-ink"><UseMark kind={kind} />{kind === "skill" ? t("turns.skills") : "MCP"}<span className="pl-1 font-normal tabular-nums text-soft">{t("turns.stats.times", { count: calls(list) })}</span></h3>
    <ul className="m-0 list-none p-0">{(rest ? list.slice(0, SHOWN) : list).map(row)}</ul>
    {rest > 0 && <><DisclosureBody open={whole}><ul className="m-0 list-none p-0">{list.slice(SHOWN).map(row)}</ul></DisclosureBody>
      <button type="button" aria-expanded={whole} onClick={event => { if (whole) keepPressedRow(event.currentTarget); setWhole(!whole); }} className="group/row flex min-h-8 w-full items-center justify-between border-t border-rule text-left text-soft hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11">{whole ? t("turns.stats.fewer") : t("turns.stats.more", { count: rest })}<DisclosureChevron open={whole} /></button></>}</section>;
}
