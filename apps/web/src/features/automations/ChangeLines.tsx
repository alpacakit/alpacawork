import type { HistoryEntry, HistoryRestoreInput } from "@alpacawork/contract";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { DisclosureBody, MoreLine } from "@/components/ui/disclosure";
import { LIST_BOX } from "@/components/ui/list-row";
import { useReadLine } from "@/components/ui/read-line";
import type { ActionContext } from "@/features/change-history/ChangeActions";
import { ChangeHistoryRowDetail, FollowedRowDetail } from "@/features/change-history/ChangeHistoryRowDetail";
import { useChangeHistoryList, useOpenedWait, type ChangeHistoryScope } from "@/features/change-history/data";
import { GitRef } from "@/features/change-history/GitRefs";
import { followsFiles, gitForm, linesAcrossDays, type HistoryLine } from "@/features/change-history/grouping";
import { LineRow } from "@/features/change-history/LineRow";
import { changeListAddress } from "@/features/change-history/place";
import { RestoreDrawer } from "@/features/change-history/RestoreDrawer";
import { openAsTab } from "@/features/inbox/state";
import { revealUnfolding } from "@/features/reader/reading-position";
import { useAutomationChangeVersion } from "./data";

/** How many changes of a run stand before the rest is folded. */
const FIRST = 5;
const ROWS = "isolate m-0 list-none p-0";

/** The changes of a scope that belongs to one automation, a line each: read again when the automation or a task it created moves. */
export function useChangeLines(automation: string, scope: ChangeHistoryScope, on = true) {
  const list = useChangeHistoryList(scope, useAutomationChangeVersion(automation), [], on);
  const lines = useMemo(() => list.isPending ? undefined : linesAcrossDays(list.entries), [list.isPending, list.entries]);
  return { list, lines };
}

const isGit = (line: HistoryLine) => line.entry.target.kind === "git";
/** The pull requests and commits of a line. Commits are what a pull request is made of: beside one they wait folded. */
function gitOf({ refs }: HistoryLine) {
  const pulls = refs.filter(ref => gitForm(ref) !== "commit"), commits = refs.filter(ref => gitForm(ref) === "commit");
  return pulls.length ? { refs: pulls, folded: commits } : { refs: commits, folded: [] };
}
/** The rows the lines take: a pull request or a commit has one of its own. */
export const countOf = (lines: readonly HistoryLine[]) => lines.reduce((sum, line) => sum + (isGit(line) ? gitOf(line).refs.length : 1), 0);

function GitLine({ line }: { line: HistoryLine }) {
  const { t } = useTranslation("automations");
  const [open, setOpen] = useState(false), { refs, folded } = gitOf(line);
  const rows = (entries: readonly HistoryEntry[]) => entries.map(entry => <GitRef key={entry.target.id} entry={entry} asLine group={undefined} onOpenView={openAsTab} />);
  return <>{rows(refs)}
    {folded.length > 0 && <li className="ps-6"><MoreLine data-change-commits label={t(open ? "runs.commitsHide" : "runs.commits", { count: folded.length })} open={open} onClick={() => setOpen(!open)} />
      <DisclosureBody open={open} release><ul className={ROWS}>{rows(folded)}</ul></DisclosureBody></li>}</>;
}

/** What stands open under a line: the change shown there, and whether the press that asked for it is still to bring it into view. */
type Opened = { seq: number; reveal: boolean };

/** A change, opened under its line once what it shows is read. */
function ChangeLine({ line, opened, dated, onOpen, goTo, ...context }: {
  line: HistoryLine; opened: Opened | undefined; dated: boolean; onOpen: (opened: Opened | undefined) => void; goTo: (seq: number) => void;
} & ActionContext) {
  const row = useRef<HTMLLIElement>(null);
  const { entry } = line, open = opened !== undefined, chosen = line.entries.find(each => each.seq === opened?.seq) ?? entry;
  const shown = chosen === entry ? [...line.entries].reverse() : [chosen];
  const { shown: unfolds, busy, mark } = useReadLine(open, useOpenedWait(entry, shown, open));
  const reveals = unfolds && opened!.reveal;
  useEffect(() => {
    if (!reveals) return;
    revealUnfolding(row.current!.querySelector<HTMLElement>("[data-change-line]")!);
    // Once for a press: drawn anew (the rest of the lines folded and shown again), it stays where it is read.
    onOpen({ ...opened!, reveal: false });
  }, [reveals]);
  return <li ref={row} className={LIST_BOX}>
    <LineRow line={line} dated={dated} inAutomation={context.shownAutomation} inTask={context.inTask} end={mark} aria-expanded={open} aria-busy={busy || undefined} data-active={open || undefined} onClick={() => onOpen(open ? undefined : { seq: entry.seq, reveal: true })} />
    <DisclosureBody open={unfolds} release swap=""><div className="py-2 ps-6 pb-4">
      {followsFiles(entry) ? <FollowedRowDetail entry={entry} group={undefined} {...context} />
        : <ChangeHistoryRowDetail shown={shown} relatedEntries={[]} onSelectEntry={goTo} {...context} />}
    </div></DisclosureBody>
  </li>;
}

/**
 * Changes, a line each. One that is pressed opens under its line, so the page they stand on is never left; a pull
 * request or a commit opens on its own page.
 */
export function ChangeLines({ lines, automation, target, task, whole = false }: {
  lines: readonly HistoryLine[]; automation: string;
  /** The one item whose changes these are. */
  target?: string;
  /** The one task they were all made by, not named on each. */
  task?: string;
  /** Every line stands, each with its date: the lines are the page. */
  whole?: boolean;
}) {
  const { t } = useTranslation("changes");
  // The change shown under each line that is open. One closes only when it is pressed: closing it as another opens would move that one away.
  const [open, setOpen] = useState<Readonly<Record<string, Opened | undefined>>>({}), [all, setAll] = useState(whole);
  const root = useRef<HTMLDivElement>(null);
  const [restore, setRestore] = useState<{ request: HistoryRestoreInput; anchor: HistoryEntry } | null>(null);
  const openAt = (id: string, opened: Opened | undefined) => setOpen(were => ({ ...were, [id]: opened }));
  /** Goes on to a change another one names: under its own line, or in the change history where it is not among these. */
  const goTo = (seq: number) => {
    const line = lines.find(({ seqs }) => seqs.has(seq));
    if (!line) return openAsTab(changeListAddress({ seq }));
    flushSync(() => { setAll(true); openAt(line.id, { seq, reveal: false }); });
    const row = root.current?.querySelector<HTMLElement>(`[data-change-line="${line.entry.seq}"][aria-expanded]`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
    openAt(line.id, { seq, reveal: true });
  };
  const rest = lines.length - FIRST, shown = all || rest <= 1 ? lines : lines.slice(0, FIRST);
  const context = { onOpenView: openAsTab, shownAutomation: automation, shownTarget: target, inTask: task,
    onRequestRestore: (request: HistoryRestoreInput, anchor: HistoryEntry) => setRestore({ request, anchor }) };
  return <div ref={root} data-change-lines className="@container/changes">
    <ul className={ROWS}>{shown.map(line => isGit(line) ? <GitLine key={line.id} line={line} />
      : <ChangeLine key={line.id} line={line} opened={open[line.id]} dated={whole} onOpen={opened => openAt(line.id, opened)} goTo={goTo} {...context} />)}</ul>
    {!whole && rest > 1 && <MoreLine data-change-lines-rest label={all ? t("automations:runs.fewer") : t("card.more", { count: rest })} open={all} onClick={() => setAll(!all)} />}
    <RestoreDrawer request={restore?.request ?? null} anchorEntry={restore?.anchor ?? null} onClose={() => setRestore(null)} onOpenView={openAsTab} shownAutomation={automation} />
  </div>;
}
