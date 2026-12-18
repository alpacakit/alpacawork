import { memo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { liveWorkTimeMs, totalTokenCounters as sum, type TaskRunStats } from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { ReadFailure, ReadNote } from "@/components/ui/loadable";
import { Message } from "@/components/ui/message";
import { Rising } from "@/components/ui/rising";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useWorkspaceInfo } from "@/data/queries";
import { workTimeWords } from "@/domain/work-time-words";
import { useConnection } from "@/data/connection";
import { useOfflineShown } from "@/data/reach";
import { useFadeIn } from "@/lib/motion";
import { useNow } from "@/state/clock";
import { turnResources, useKeptUp } from "@/data/turns";
import { agentModelName } from "@/domain/agent-label";
import { tokenText } from "@/domain/tokens";
import { keepPressedRow } from "../reading-position";
import { Seg } from "@/components/ui/tabs";
import { Icon } from "@/components/ui/icon";
import { useTaskMarks } from "./task-facts";
import { UseMark } from "@/components/ui/use-mark";
import { useTurnWords } from "./turn-words";

const calls = (list: readonly { calls: number }[]) => list.reduce((total, each) => total + each.calls, 0);

/**
 * The Task's Stats page: its figures over its witnessed Runs, by kind of token, by model, by skill and by MCP, for the
 * Task alone or with the Tasks under it, each read again for the version History says they are of. The Tasks under it
 * are read only when asked for.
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
  // History holds no witnessed Run of the Task yet.
  if (!line) return !ready ? <Message tone="empty" size="line" title={t("turns.stats.none")} />
    : offline ? <ReadNote kind="absent" /> : <RegionSkeleton shape="stats" />;
  // The other choice's figures stand, faded, until its own are read.
  const waiting = below && !all.data, shown = below ? all.data?.stats ?? line : line;
  return <div ref={box} data-run-stats className="pb-6">
    <Seg label={t("turns.stats.title")} value={below ? "subtree" : "self"} onChange={next => setBelow(next === "subtree")} items={[["self", t("turns.stats.self")], ["subtree", t("turns.stats.subtree")]]} />
    {waiting && all.isError ? <ReadFailure className="mt-3" error={all.error} what={t("turns.stats.unread")} retry={() => all.refetch()} />
      : <div aria-busy={waiting || undefined} className={`transition-opacity duration-(--motion-base) ${waiting ? "opacity-40" : ""}`}>
        {shown.runs ? <Figures key={String(below && !waiting)} stats={shown} />
          : <Message tone="empty" size="line" className="mt-4" title={t("turns.stats.none")} />}</div>}
  </div>;
}

const modelKey = (model: TaskRunStats["models"][number]) => `${model.role}${model.agent}${model.modelId}${model.effort}`;
const Tokens = ({ value }: { value: number }) => <Rising value={value} say={tokenText} />;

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

const Figures = memo(function Figures({ stats }: { stats: TaskRunStats }) {
  const { t } = useTurnWords();
  const { t: tu } = useTranslation("ui");
  const models = [...stats.models].sort((a, b) => (b.tokens ?? -1) - (a.tokens ?? -1) || b.runs - a.runs || a.agent.localeCompare(b.agent));
  const most = Math.max(1, ...models.map(model => model.tokens ?? 0));
  const live = stats.runningSince.length;
  const notes = [stats.tokensUnknown > 0 && t("turns.stats.tokensUnknown", { count: stats.tokensUnknown }), stats.usesUnknown > 0 && t("turns.stats.usesUnknown", { count: stats.usesUnknown })].filter(note => note !== false);
  const hasUses = stats.skills.length > 0 || stats.mcp.length > 0;
  return <div className="mt-4">
    {/* The whole first and largest: what the task took, read before what it is made of. */}
    <div data-stats-total><dl className="m-0 flex flex-wrap gap-x-10 gap-y-3">
      <div className="min-w-0 max-w-full"><dt className="text-sm text-soft">{t("turns.columns.time")}</dt><dd className={LEAD}><LiveWorkTime ms={stats.ms} runningSince={stats.runningSince} /></dd></div>
      <div className="min-w-0 max-w-full"><dt className="text-sm text-soft">{t("turns.columns.tokens")}</dt><dd className={LEAD}>
        {stats.tokens !== null ? <Tokens value={sum(stats.tokens)} /> : <span className="text-lg font-medium text-soft">{tu("inbox.widgets.noRecord")}</span>}
      </dd></div>
    </dl>
    <p className="m-0 mt-1 text-sm text-soft tabular-nums"><Rising value={stats.runs} say={count => live > 0 ? t("turns.stats.runsTimesLive", { count, live }) : t("turns.stats.runsTimes", { count })} /></p></div>
    {/* Token composition sits directly under the totals so the reader sees how the headline token number divides before reading per-model rows. */}
    <TokenParts tokens={stats.tokens} />
    <section data-stats-models className="mt-6"><h3 className={`${HEADING} mb-1`}>{t("turns.stats.models")}</h3>
      <ul className="m-0 list-none p-0">{models.map(model => <ModelLine key={modelKey(model)} model={model} most={most} />)}</ul></section>
    {hasUses && <div className="@container/uses"><div className="grid gap-x-10 @2xl/uses:grid-cols-2"><UseList kind="skill" list={stats.skills} /><UseList kind="mcp" list={stats.mcp} /></div></div>}
    {/* One note a line: no language's way of running sentences together is assumed. */}
    <div className="mt-6 flex flex-col gap-0.5 text-xs text-muted">{[t("turns.stats.ended"), ...notes].map(note => <p key={note} className="m-0">{note}</p>)}</div></div>;
});

const LEAD = "m-0 break-words text-display font-semibold text-ink tabular-nums";
const NUMBER = "text-right whitespace-nowrap tabular-nums";
/** What a figure is, for a reader that does not see the column it stands in. */
function Said({ of }: { of: "time" | "tokens" }) {
  const { t } = useTurnWords();
  return <span className="sr-only">{t(`turns.columns.${of}`)} </span>;
}
const HEADING = "m-0 min-w-0 text-sm font-semibold text-ink";
const SHARE_FILL = "color-mix(in oklab, var(--inbox-accent, var(--option-param)) 72%, var(--inbox-sheet, var(--bg)))";
/** A share of the most, as the bars beside names say it. */
const Share = ({ of, most, className = "h-1" }: { of: number; most: number; className?: string }) => <span aria-hidden className={`block overflow-hidden rounded-full bg-rule ${className}`}><i className="block h-full rounded-full" style={{ width: `${of ? Math.max(1, of / most * 100) : 0}%`, background: SHARE_FILL }} /></span>;

function roleLabel(role: TaskRunStats["models"][number]["role"], t: ReturnType<typeof useTurnWords>["t"]): string {
  if (role === "owner") return t("reportFeed.row.party.self");
  if (role === "child") return t("reportFeed.row.party.child");
  if (role === "childMember") return t("turns.stats.role.childMember");
  return t("reportFeed.row.party.member");
}

function ModelLine({ model, most }: { model: TaskRunStats["models"][number]; most: number }) {
  const { t } = useTurnWords();
  const [open, setOpen] = useState(false), first = model.words[0];
  const role = roleLabel(model.role, t);
  const live = model.runningSince.length;
  const inside = <span className="flex w-full flex-col gap-1">
    <span className="flex items-baseline gap-3"><span className="min-w-0 flex-1 truncate font-medium text-ink">{agentModelName(model.modelId, model.effort, model.agent).full}</span>
      <span className={`${NUMBER} font-semibold text-ink`}><Said of="tokens" />{model.tokens !== null ? <Tokens value={model.tokens} /> : <span className="font-normal text-muted">–</span>}</span>
      <span className="flex h-lh w-3 flex-none items-center justify-end">{first && <Icon name="right" className={`size-3 transition-transform duration-(--motion-base) ${open ? "rotate-90 text-ink" : "text-muted"}`} />}</span></span>
    <span data-stats-model-meta className="flex items-baseline gap-3 pr-6 text-sm text-soft"><span className="min-w-0 flex-1 truncate">{live > 0 ? t("turns.stats.roleRunsLive", { role, count: model.runs, live }) : t("turns.stats.roleRuns", { role, count: model.runs })}</span><span className={NUMBER}><Said of="time" /><LiveWorkTime ms={model.ms} runningSince={model.runningSince} /></span></span>
    <span className="mt-1 pr-6"><Share of={model.tokens ?? 0} most={most} className="h-0.5" /></span></span>;
  const row = "flex w-full py-3 text-left";
  return <li className="border-t border-rule first:border-t-0">{first ? <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); setOpen(!open); }} className={`group/row ${row} hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11`}>{inside}</button> : <div className={row}>{inside}</div>}
    {first && <DisclosureBody open={open}><div className="pr-6 pb-3 text-sm text-row-words">{model.output !== null && <p className="m-0 mb-1 text-soft tabular-nums">{t("turns.stats.outputOf", { tokens: tokenText(model.output) })}</p>}
      <ul className="m-0 flex list-disc flex-col gap-1 pl-4 marker:text-soft">{model.words.map((words, at) => <li key={at}>{words}</li>)}</ul></div></DisclosureBody>}</li>;
}

/** What the tokens are, from the dearest kind to the least, deeper as it is dearer. */
const PARTS = [["output", 100], ["input", 74], ["cacheWrite", 50], ["cacheRead", 28]] as const;
const partColor = (depth: number) => `color-mix(in oklab, var(--inbox-accent, var(--option-param)) ${depth}%, var(--inbox-sheet, var(--bg)))`;
function TokenParts({ tokens }: { tokens: TaskRunStats["tokens"] }) {
  const { t } = useTurnWords();
  if (!tokens) return null;
  const total = sum(tokens);
  if (!total) return null;
  return <section data-stats-token-parts className="mt-5 rounded-lg border border-rule bg-well px-3.5 py-3"><h3 className={`${HEADING} mb-2`}>{t("turns.stats.parts")}</h3>
    <div aria-hidden className="mb-2.5 flex h-1.5 gap-px overflow-hidden rounded-full bg-rule">{PARTS.map(([kind, depth]) => tokens[kind] > 0 && <i key={kind} className="min-w-[3px]" style={{ flexGrow: tokens[kind], flexBasis: 0, background: partColor(depth) }} />)}</div>
    <dl className="m-0 flex flex-col gap-1 text-sm">{PARTS.map(([kind, depth]) => <div key={kind} className="flex items-center gap-2"><i aria-hidden className="size-2 flex-none rounded-xs" style={{ background: partColor(depth) }} /><dt className="min-w-0 flex-1 text-soft">{t(`turns.stats.${kind}`)}</dt>
      <dd className="m-0 grid grid-cols-[4.25rem_3rem] text-right tabular-nums"><span className="text-ink"><Tokens value={tokens[kind]} /></span><span className="text-muted">{percentOf(tokens[kind], total)}</span></dd></div>)}</dl></section>;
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
  return <section className="mt-6 text-sm"><h3 className={`${HEADING} mb-2 flex items-center gap-1`}><UseMark kind={kind} />{kind === "skill" ? t("turns.skills") : "MCP"}<span className="pl-1.5 font-normal tabular-nums text-muted">{t("turns.stats.times", { count: calls(list) })}</span></h3>
    <div><ul className="m-0 list-none p-0">{(rest ? list.slice(0, SHOWN) : list).map(row)}</ul>
    {rest > 0 && <><DisclosureBody open={whole}><ul className="m-0 list-none p-0">{list.slice(SHOWN).map(row)}</ul></DisclosureBody>
      <button type="button" aria-expanded={whole} onClick={event => { if (whole) keepPressedRow(event.currentTarget); setWhole(!whole); }} className="group/row flex min-h-8 w-full items-center justify-between text-left text-soft hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:min-h-11">{whole ? t("turns.stats.fewer") : t("turns.stats.more", { count: rest })}<DisclosureChevron open={whole} /></button></>}</div></section>;
}
