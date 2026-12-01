import { memo, useMemo, useRef, useState, type ReactNode } from "react";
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
      <div className="flex gap-1">{[false, true].map(each => <button key={String(each)} type="button" aria-pressed={below === each} onClick={() => setBelow(each)} className={`min-h-7 rounded-sm px-2 narrow:min-h-11 ${below === each ? "bg-hover font-semibold text-ink" : "text-soft hover:text-ink"}`}>{t(each ? "turns.stats.subtree" : "turns.stats.self")}</button>)}</div>
      {waiting && all.isError ? <ReadFailure className="mt-3" error={all.error} what={t("turns.stats.unread")} retry={() => all.refetch()} /> : <div aria-busy={waiting || undefined} className={`transition-opacity duration-(--motion-base) ${waiting ? "opacity-40" : ""}`}><Figures key={String(below && !waiting)} stats={shown} taskId={taskId} below={below && !waiting} /></div>}
    </div></DisclosureBody></div>;
});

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
  const figure = (label: string, value: ReactNode) => <div><p className="m-0 text-soft">{label}</p><p className="m-0 text-base font-semibold tabular-nums text-ink">{value}</p></div>;
  const notes = [stats.tokensUnknown > 0 && t("turns.stats.tokensUnknown", { count: stats.tokensUnknown }), stats.usesUnknown > 0 && t("turns.stats.usesUnknown", { count: stats.usesUnknown })].filter(Boolean);
  return <div className="mt-3 flex flex-col gap-4">
    <div className="grid grid-cols-3 gap-4">{figure(t("turns.stats.time"), <Worked taskId={taskId} ended={stats.ms} below={below} />)}{figure(t("turns.columns.tokens"), <Tokens value={sum(stats.tokens)} />)}{figure(t("turns.stats.runs"), <Rising value={stats.runs} say={count => t("turns.stats.runsTimes", { count })} />)}</div>
    <div><p className="m-0 mb-1 text-soft">{t("turns.stats.models")}</p><ul className="m-0 list-none p-0">{[...stats.models].sort((a, b) => b.tokens - a.tokens).map(model => <ModelLine key={modelKey(model)} model={model} />)}</ul></div>
    <dl className="m-0 grid grid-cols-2 gap-x-6 narrow:grid-cols-1">{(["input", "output", "cacheRead", "cacheWrite"] as const).map(kind => <div key={kind} className="flex justify-between border-t border-rule py-1"><dt className="text-soft">{t(`turns.stats.${kind}`)}</dt><dd className="m-0 tabular-nums text-ink"><Tokens value={stats.tokens[kind]} /></dd></div>)}</dl>
    <div className="grid grid-cols-2 gap-6 narrow:grid-cols-1"><UseList kind="skill" list={stats.skills} /><UseList kind="mcp" list={stats.mcp} /></div>
    <p className="m-0 text-micro text-soft">{[t("turns.stats.ended"), ...notes].join(" ")}</p></div>;
});

function ModelLine({ model }: { model: TaskRunStats["models"][number] }) {
  const { t } = useTurnWords(), { t: tree } = useTranslation("tree");
  const [open, setOpen] = useState(false), more = model.words.length > 1, first = model.words[0];
  const role = t(`reportFeed.row.party.${model.role === "owner" ? "self" : model.role === "child" ? "child" : "member"}`);
  const inside = <><span className="flex flex-wrap items-baseline gap-x-2"><span className="font-semibold text-ink">{agentModelName(model.modelId, model.effort, model.agent).full}</span><span className="text-soft">{t("turns.stats.roleRuns", { role, count: model.runs })}</span>
    <span className="ml-auto flex gap-x-2 whitespace-nowrap tabular-nums text-soft"><span>{workTimeWords(model.ms, tree)}</span><span>{t("turns.stats.outputOf", { tokens: tokenText(model.output) })}</span><span className="text-ink"><Tokens value={model.tokens} /></span></span></span>
    {first && <span className="flex items-end gap-2"><span className={`min-w-0 flex-1 text-row-words ${open ? "" : "line-clamp-2"}`}>{first}{more && !open && <span className="whitespace-nowrap text-soft"> {t("turns.stats.more", { count: model.words.length - 1 })}</span>}</span>{more && <span className="flex h-lh items-center"><DisclosureChevron open={open} /></span>}</span>}</>;
  return <li className="border-t border-rule">{more ? <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); setOpen(!open); }} className="group/row flex w-full flex-col gap-0.5 py-2 text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink">{inside}</button> : <div className="flex flex-col gap-0.5 py-2">{inside}</div>}
    {more && <DisclosureBody open={open}><ul className="m-0 list-none p-0 pb-2">{model.words.slice(1).map((words, at) => <li key={at} className="py-0.5 text-row-words">{words}</li>)}</ul></DisclosureBody>}</li>;
}

function UseList({ kind, list }: { kind: "skill" | "mcp"; list: TaskRunStats["skills"] }) {
  const { t } = useTurnWords();
  const most = Math.max(1, ...list.map(each => each.calls));
  return <div><p className="m-0 mb-1 flex items-center gap-1 text-soft"><UseMark kind={kind} />{kind === "skill" ? t("turns.skills") : "MCP"}<span className="tabular-nums text-ink">{t("turns.stats.times", { count: calls(list) })}</span></p>
    <ul className="m-0 list-none p-0">{list.map(each => <li key={each.name} className="grid w-full grid-cols-[minmax(0,1fr)_72px_3ch] items-center gap-2 border-t border-rule py-1"><span className="min-w-0 break-words text-ink">{each.name}</span>
      <span className="h-1 rounded-full bg-option-param opacity-60" style={{ width: `${Math.max(6, each.calls / most * 100)}%` }} /><span className="text-right tabular-nums"><Rising value={each.calls} /></span></li>)}</ul></div>;
}
