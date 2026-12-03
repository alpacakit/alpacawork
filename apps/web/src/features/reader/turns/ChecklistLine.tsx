import { memo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CheckStatus, ChecklistSummary, TaskChecklistView } from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon, type IconName } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { useWorkspaceInfo } from "@/data/queries";
import { turnResources, useKeptUp } from "@/data/turns";
import { agentModelName } from "@/domain/agent-label";
import { keepPressedRow } from "../reading-position";
import { useTurnWords } from "./turn-words";

type Group = TaskChecklistView["groups"][number];
type Item = Group["items"][number];
type Event = Item["events"][number];
type Senders = TaskChecklistView["senders"];

/** An item's state in the colour the rest of the screen gives it: passed, sent back, still to check, set aside. */
const TONE = { ok: "text-done", ng: "text-(--sent-back)", unchecked: "text-soft", excluded: "text-muted" } as const satisfies Record<CheckStatus, string>;
/** Drawn as one family with the task states (done, to do): a ring, and what became of the check inside it. */
const MARK = { ok: "done", ng: "failed", unchecked: "todo", excluded: "setAside" } as const satisfies Record<CheckStatus, IconName>;
/** What is to be checked: everything but what was set aside. */
const counted = (summary: ChecklistSummary) => summary.ok + summary.ng + summary.unchecked;
const ROW = "group/row flex w-full min-w-0 gap-2 text-left hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink";

/**
 * The Task's checklist under its figures: one line of how far its checks are, opened to its folders and their checks,
 * each check to its pass condition and every result sent to it. `last`: the checklist's last event History says.
 */
export const ChecklistLine = memo(function ChecklistLine({ taskId, last }: { taskId: string; last: string | undefined }) {
  const { t } = useTurnWords();
  const root = useWorkspaceInfo(info => info.root);
  const [open, setOpen] = useState(false);
  const ready = last !== undefined;
  const read = useQuery({ ...turnResources.checklist(root, taskId, last ?? ""), enabled: ready });
  useKeptUp(read, read.data?.of, last, ready);
  if (!ready) return null;
  const failure = <div className="flex min-h-11 items-center border-b border-rule py-1.5"><ReadFailure className="flex-1" error={read.error ?? undefined} what={t("turns.checklist.unread")} retry={() => read.refetch()} /></div>;
  if (read.errorUpdateCount && !read.data) return failure;
  const list = read.data?.checklist;
  if (!list || !list.groups.length) return null;
  // What is held is older than what History says, and reading it again failed: the counts above may no longer hold.
  const behind = read.isError && read.data?.of !== last;
  const { summary } = list;
  return <div data-checklist>
    <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); setOpen(!open); }} className={`${ROW} min-h-11 items-center border-b border-rule py-1.5 text-xs text-soft`}>
      <span className="cap-box flex-none font-semibold text-ink">{t("turns.checklist.title")}</span>
      <Tally summary={summary} />
      <span className="ml-auto flex flex-none items-center"><DisclosureChevron open={open} /></span></button>
    {behind && failure}
    <DisclosureBody open={open}><ul className="m-0 list-none border-b border-rule p-0 py-1 text-xs">{list.groups.map(group => <Folder key={group.path ?? ""} group={group} senders={list.senders} />)}</ul></DisclosureBody>
  </div>;
});

/** "OK 4/6 · NG 1 · Unchecked 1": what passed of what is to be checked, then only the counts that are there. */
function Tally({ summary }: { summary: ChecklistSummary }) {
  const { t } = useTurnWords();
  const parts = [
    <span key="ok" className="whitespace-nowrap text-ink">{t("turns.checklist.ok", { ok: summary.ok, total: counted(summary) })}</span>,
    summary.ng > 0 && <span key="ng" className="whitespace-nowrap text-(--sent-back)">{t("turns.checklist.ng", { n: summary.ng })}</span>,
    summary.unchecked > 0 && <span key="unchecked" className="whitespace-nowrap text-ink">{t("turns.checklist.unchecked", { n: summary.unchecked })}</span>,
    summary.excluded > 0 && <span key="excluded" className="whitespace-nowrap text-muted">{t("turns.checklist.excluded", { n: summary.excluded })}</span>,
  ].filter(Boolean);
  // Each count stays whole and the line wraps between them where a language's words do not fit the width.
  return <span className="min-w-0 tabular-nums">{parts.flatMap((part, at) => at ? [<span key={`dot${at}`} className="text-muted">{t("turns.checklist.dot")}</span>, part] : [part])}</span>;
}

function Folder({ group, senders }: { group: Group; senders: Senders }) {
  const { t } = useTurnWords();
  return <li className="border-t border-rule first:border-t-0">
    {/* A folder is a heading under the line above it: quieter than the line, its count right beside its name. */}
    <div className="flex min-h-9 items-center gap-2 font-semibold text-soft narrow:min-h-11"><span className="min-w-0 truncate">{group.path ?? t("turns.checklist.own")}</span>
      <span className="flex-none font-normal tabular-nums">{t("turns.checklist.of", { ok: group.summary.ok, total: counted(group.summary) })}</span></div>
    <ul className="m-0 list-none p-0 pb-1">{group.items.map(item => <Check key={item.id} item={item} senders={senders} />)}</ul></li>;
}

function Check({ item, senders }: { item: Item; senders: Senders }) {
  const { t } = useTurnWords();
  const [open, setOpen] = useState(false);
  const global = globalCheck(item.source);
  const said = lastNote(item);
  return <li>
    {/* Each part sits on the first line of the words, so a line that unfolds to its whole text keeps its mark and
        its count where they were; the padding centres one line in the row's height. */}
    <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); setOpen(!open); }} className={`${ROW} items-start py-[calc((2rem-1lh)/2)] pl-3 text-soft narrow:py-[calc((2.75rem-1lh)/2)]`}>
      <span className={`flex h-lh flex-none items-center ${TONE[item.status]}`}><Icon name={MARK[item.status]} className="size-4" /></span>
      <span className="sr-only">{t(`turns.checklist.status.${item.status}`)}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 gap-2">
          <span className={`min-w-0 flex-1 ${open ? "break-words" : "truncate"} ${item.status === "excluded" ? "text-muted line-through" : "text-ink"}`}>{item.text}</span>
          {item.ngs > 0 && <span className={`flex-none tabular-nums ${item.status === "ng" ? "text-(--sent-back)" : "text-soft"}`}>{t("turns.checklist.ngs", { n: item.ngs })}</span>}</span>
        {/* What the result that stands said, so a reader sees why each check passed or failed without opening it;
            opened, the same words are in the log below. It folds as the log unfolds, so the rows below move one way. */}
        {said && <DisclosureBody open={!open}><span className="block truncate text-soft">{said}</span></DisclosureBody>}</span>
      <span className="flex h-lh flex-none items-center"><DisclosureChevron open={open} /></span></button>
    <DisclosureBody open={open}><div className="pb-3 pl-9 pr-5.5 text-row-words">
      {global && <p className="m-0 mb-2 text-soft">{t("turns.checklist.follows", { check: global })}</p>}
      {/* Moved from a done condition, the pass condition is the line itself: said once, on the line. */}
      {item.pass.trim() !== item.text.trim() && <>
        <p className="m-0 text-soft">{t("turns.checklist.pass")}</p>
        <p className="m-0 mb-2 whitespace-pre-wrap text-ink">{item.pass}</p></>}
      <p className="m-0 mb-2 text-soft">{t("turns.checklist.howLabel")}<span className="text-ink">{t(`turns.checklist.how.${item.how}`)}</span></p>
      {global && (item.howText || item.command) && <p className="m-0 mb-2 text-soft">{t("turns.checklist.howHere")}
        {item.howText && <span className="whitespace-pre-wrap text-ink">{item.howText}</span>}
        {item.command && <code className={`${item.howText ? "block " : ""}font-mono break-all whitespace-pre-wrap text-ink`}>{item.command}</code>}</p>}
      {item.reason && <p className="m-0 mb-2 text-soft">{t("turns.checklist.reason", { reason: item.reason })}</p>}
      <p className="m-0 text-soft">{t("turns.checklist.log")}</p>
      <ol className="m-0 flex list-none flex-col gap-2 p-0">{[...item.events].reverse().map(event => <Sent key={event.seq} event={event} senders={senders} />)}</ol>
    </div></DisclosureBody></li>;
}

/** The note of the result an item's state comes from; none once the item is reopened or set aside. */
export const lastNote = (item: Pick<Item, "status" | "events">) => {
  if (item.status !== "ok" && item.status !== "ng") return undefined;
  for (const event of [...item.events].reverse()) if ((event.kind === "ok" || event.kind === "ng") && !event.uncounted) return event.detail.note?.trim() || undefined;
  return undefined;
};

/** The global check an item follows: the one its project check follows, or the check itself when it was taken from the global list. */
export const globalCheck = (source: Item["source"]) =>
  source.kind !== "catalog" ? undefined : source.global?.check ?? (source.project === null ? source.check : undefined);

/** One event of an item: when, who sent it, what it said, and for a test the run it was. One that did not count is shown so. */
function Sent({ event, senders }: { event: Event; senders: Senders }) {
  const { t, clock } = useTurnWords();
  const who = useSender(event.run, senders);
  const sent = event.kind === "ok" || event.kind === "ng";
  const what = sent ? t(`turns.checklist.status.${event.kind}`) : t(`turns.checklist.event.${event.kind}`);
  // A result stands out in its state's colour; what was done to the item itself (added, reopened, set aside) reads as plain words.
  const tone = event.uncounted ? "text-soft" : event.kind === "ok" ? "font-semibold text-done" : event.kind === "ng" ? "font-semibold text-(--sent-back)" : "text-ink";
  const detail = sent ? event.detail : undefined;
  const trial = detail?.trial;
  const said = detail && !trial && detail.exitCode !== undefined;
  return <li className="flex flex-col">
    <span className="flex flex-wrap items-baseline gap-x-2"><span className="tabular-nums text-soft">{clock(event.at)}</span><span className={`${tone} ${event.uncounted ? "line-through" : ""}`}>{what}</span>
      {who && <span className="text-soft">{who}</span>}
      {detail && detail.via !== "ok" && detail.via !== "ng" && <span className="text-soft">{t(`turns.checklist.via.${detail.via}`)}</span>}
      {event.uncounted && <span className="text-soft">{t(`turns.checklist.uncounted.${event.uncounted}`)}</span>}</span>
    {trial && <span className="flex flex-wrap gap-x-2 text-soft"><code className="font-mono break-all whitespace-pre-wrap text-ink">{shellCommand(trial.argv)}</code>
      <span className="whitespace-nowrap">{t("turns.checklist.exit", { code: detail.exitCode })}</span>
      <span className="whitespace-nowrap">{trial.commit ? t("turns.checklist.commit", { commit: trial.commit.slice(0, 7) }) : t("turns.checklist.noCommit")}</span>
      <span className={`whitespace-nowrap ${trial.dirty === true ? "font-semibold text-ink" : ""}`}>{t(trial.dirty === null ? "turns.checklist.dirtyUnknown" : trial.dirty ? "turns.checklist.dirty" : "turns.checklist.clean")}</span></span>}
    {said && <span className="text-soft">{t("turns.checklist.exit", { code: detail.exitCode })}</span>}
    {detail?.note && <span className="whitespace-pre-wrap text-ink">{detail.note}</span>}
  </li>;
}

/** Words a shell reads as its own syntax where a command starts, so typed bare there they would not run as the test did. */
const RESERVED = new Set(["!", "[[", "]]", "{", "}", "case", "coproc", "do", "done", "elif", "else", "esac", "fi", "for", "function", "if", "in", "select", "then", "time", "until", "while"]);
/**
 * A test's command as a shell would need it typed to run the same: spaces and empty arguments keep their bounds, and a
 * command named like a reserved word or an assignment (`name=value`) is quoted so it still runs as the command.
 */
export const shellCommand = (argv: readonly string[]) => argv.map((word, at) =>
  /^[\w@%+=:,./-]+$/u.test(word) && !(at === 0 && (RESERVED.has(word) || word.includes("="))) ? word : `'${word.replaceAll("'", "'\\''")}'`).join(" ");

/** Who sent an event, as the Run was launched: its seat then and its model. */
function useSender(run: string | null, senders: Senders): string | null {
  const { t } = useTurnWords();
  if (!run) return null;
  const found = senders[run];
  if (!found) return run;
  const seat = found.role === "owner" ? t("reportFeed.row.party.self") : t("reportFeed.row.party.member");
  return `${seat} ${agentModelName(found.modelId, found.effort, found.agent).full}`;
}
