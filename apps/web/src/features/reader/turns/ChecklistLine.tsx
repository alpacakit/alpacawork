import { memo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CheckStatus, ChecklistSummary, TaskChecklistView } from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { ReadFailure } from "@/components/ui/loadable";
import { usePeopleFor, useWorkspaceInfo } from "@/data/queries";
import { turnResources, useKeptUp } from "@/data/turns";
import { agentModelName } from "@/domain/agent-label";
import { keepPressedRow } from "../reading-position";
import { useTurnWords } from "./turn-words";

type Group = TaskChecklistView["groups"][number];
type Item = Group["items"][number];
type Event = Item["events"][number];

/** An item's state in the colour the rest of the screen gives it: passed, sent back, still to check, set aside. */
const TONE = { ok: "text-done", ng: "text-(--sent-back)", unchecked: "text-soft", excluded: "text-muted" } as const satisfies Record<CheckStatus, string>;
const MARK = { ok: "✓", ng: "✕", unchecked: "○", excluded: "–" } as const satisfies Record<CheckStatus, string>;
/** What is to be checked: everything but what was set aside. */
const counted = (summary: ChecklistSummary) => summary.ok + summary.ng + summary.unchecked;
const ROW = "group/row flex w-full min-w-0 items-center gap-2 text-left hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink";

/**
 * The Task's checklist under its figures: one line of how far its checks are, opened to its folders and their checks,
 * each check to its pass condition and every result sent to it. `last`: the checklist's last event History says.
 */
export const ChecklistLine = memo(function ChecklistLine({ taskId, last }: { taskId: string; last: number | undefined }) {
  const { t } = useTurnWords();
  const root = useWorkspaceInfo(info => info.root);
  const [open, setOpen] = useState(false);
  const ready = last !== undefined && last > 0;
  const read = useQuery({ ...turnResources.checklist(root, taskId, last ?? 0), enabled: ready });
  useKeptUp(read, read.data?.of === undefined ? undefined : String(read.data.of), last === undefined ? undefined : String(last), ready);
  if (!ready) return null;
  if (read.errorUpdateCount && !read.data) return <div className="flex min-h-11 items-center border-b border-rule py-1.5"><ReadFailure className="flex-1" error={read.error ?? undefined} what={t("turns.checklist.unread")} retry={() => read.refetch()} /></div>;
  const list = read.data?.checklist;
  if (!list || !list.groups.length) return null;
  const { summary } = list;
  return <div data-checklist>
    <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); setOpen(!open); }} className={`${ROW} min-h-11 border-b border-rule text-xs text-soft`}>
      <span className="cap-box flex-none font-semibold text-ink">{t("turns.checklist.title")}</span>
      <Tally summary={summary} />
      <span className="ml-auto flex flex-none items-center"><DisclosureChevron open={open} /></span></button>
    <DisclosureBody open={open}><ul className="m-0 list-none border-b border-rule p-0 py-1 text-xs">{list.groups.map(group => <Folder key={group.path ?? ""} group={group} taskId={taskId} />)}</ul></DisclosureBody>
  </div>;
});

/** "OK 4/6 · NG 1 · Unchecked 1": what passed of what is to be checked, then only the counts that are there. */
function Tally({ summary }: { summary: ChecklistSummary }) {
  const { t } = useTurnWords();
  const parts = [
    <span key="ok" className="text-ink">{t("turns.checklist.ok", { ok: summary.ok, total: counted(summary) })}</span>,
    summary.ng > 0 && <span key="ng" className="text-(--sent-back)">{t("turns.checklist.ng", { n: summary.ng })}</span>,
    summary.unchecked > 0 && <span key="unchecked">{t("turns.checklist.unchecked", { n: summary.unchecked })}</span>,
    summary.excluded > 0 && <span key="excluded" className="text-muted">{t("turns.checklist.excluded", { n: summary.excluded })}</span>,
  ].filter(Boolean);
  return <span className="cap-truncate min-w-0 tabular-nums">{parts.flatMap((part, at) => at ? [<span key={`dot${at}`} aria-hidden className="text-muted">{t("turns.checklist.dot")}</span>, part] : [part])}</span>;
}

function Folder({ group, taskId }: { group: Group; taskId: string }) {
  const { t } = useTurnWords();
  return <li className="border-t border-rule first:border-t-0">
    <div className="flex min-h-9 items-center gap-2 font-semibold text-ink narrow:min-h-11"><span className="min-w-0 flex-1 truncate">{group.path ?? t("turns.checklist.own")}</span>
      <span className="flex-none font-normal tabular-nums text-soft">{t("turns.checklist.of", { ok: group.summary.ok, total: counted(group.summary) })}</span></div>
    <ul className="m-0 list-none p-0 pb-1">{group.items.map(item => <Check key={item.id} item={item} taskId={taskId} />)}</ul></li>;
}

function Check({ item, taskId }: { item: Item; taskId: string }) {
  const { t } = useTurnWords();
  const [open, setOpen] = useState(false);
  return <li>
    <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); setOpen(!open); }} className={`${ROW} min-h-8 pl-3 text-soft narrow:min-h-11`}>
      <span aria-hidden className={`w-3 flex-none text-center ${TONE[item.status]}`}>{MARK[item.status]}</span>
      <span className="sr-only">{t(`turns.checklist.status.${item.status}`)}</span>
      <span className={`min-w-0 flex-1 truncate ${item.status === "excluded" ? "text-muted line-through" : "text-ink"}`}>{item.text}</span>
      {item.ngs > 0 && <span className="flex-none tabular-nums text-(--sent-back)">{t("turns.checklist.ngs", { n: item.ngs })}</span>}
      <span className="flex-none rounded-xs border border-rule px-1 text-micro text-soft">{t(`turns.checklist.how.${item.how}`)}</span>
      <DisclosureChevron open={open} /></button>
    <DisclosureBody open={open}><div className="pb-2 pl-8 pr-5.5 text-row-words">
      <p className="m-0 text-soft">{t("turns.checklist.pass")}</p>
      <p className="m-0 mb-2 whitespace-pre-wrap text-ink">{item.pass}</p>
      {item.reason && <p className="m-0 mb-2 text-soft">{t("turns.checklist.reason", { reason: item.reason })}</p>}
      <ol className="m-0 flex list-none flex-col gap-1 p-0">{[...item.events].reverse().map(event => <Sent key={event.seq} event={event} taskId={taskId} />)}</ol>
    </div></DisclosureBody></li>;
}

/** One event of an item: when, who sent it, what it said, and for a test the run it was. */
function Sent({ event, taskId }: { event: Event; taskId: string }) {
  const { t, clock } = useTurnWords();
  const who = useSender(event.run, taskId);
  const what = event.kind === "ok" || event.kind === "ng" ? t(`turns.checklist.status.${event.kind}`) : t(`turns.checklist.event.${event.kind}`);
  const tone = event.kind === "ok" ? "text-done" : event.kind === "ng" ? "text-(--sent-back)" : "text-ink";
  const detail = event.kind === "ok" || event.kind === "ng" ? event.detail : undefined;
  const trial = detail?.trial;
  const said = detail && !trial && detail.exitCode !== undefined;
  return <li className="flex flex-col">
    <span className="flex flex-wrap items-baseline gap-x-2"><span className="tabular-nums text-soft">{clock(event.at)}</span><span className={`font-semibold ${tone}`}>{what}</span>
      {who && <span className="text-soft">{who}</span>}
      {detail && detail.via !== "ok" && detail.via !== "ng" && <span className="text-soft">{t(`turns.checklist.via.${detail.via}`)}</span>}</span>
    {trial && <span className="text-soft"><code className="font-mono text-ink">{trial.argv.join(" ")}</code>{" "}{[t("turns.checklist.exit", { code: detail.exitCode }),
      trial.commit && t("turns.checklist.commit", { commit: trial.commit.slice(0, 7) }), trial.dirty === true && t("turns.checklist.dirty")].filter(Boolean).join(t("turns.checklist.dot"))}</span>}
    {said && <span className="text-soft">{t("turns.checklist.exit", { code: detail.exitCode })}</span>}
    {detail?.note && <span className="whitespace-pre-wrap text-ink">{detail.note}</span>}
    {event.kind === "dropped" && <span className="text-soft">{event.detail.reason}</span>}
  </li>;
}

/** Who sent an event, as History names an end: their seat on this Task and their model. */
function useSender(run: string | null, taskId: string): string | null {
  const { t } = useTurnWords();
  const people = usePeopleFor(taskId);
  if (!run) return null;
  const found = people.runs.get(run);
  if (!found) return run;
  const seat = people.placements.get(found.placementId)?.responsible ? t("reportFeed.row.party.self") : t("reportFeed.row.party.member");
  return `${seat} ${agentModelName(found.modelId, found.effort, found.agent).full}`;
}
