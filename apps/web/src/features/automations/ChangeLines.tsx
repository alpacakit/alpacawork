import { cn } from "@/lib/utils";
import type { HistoryEntry, HistoryRestoreInput } from "@alpacawork/contract";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { DisclosureBody, MoreLine, OpeningBody, useOpening } from "@/components/ui/disclosure";
import { LIST_BOX } from "@/components/ui/list-row";
import type { ActionContext } from "@/features/change-history/ChangeActions";
import { ChangeHistoryRowDetail, FollowedRowDetail } from "@/features/change-history/ChangeHistoryRowDetail";
import { useChangeHistoryList, type ChangeHistoryScope } from "@/features/change-history/data";
import { GitRef } from "@/features/change-history/GitRefs";
import { followsFiles, gitForm, isShownThing, linesAcrossDays, type HistoryLine } from "@/features/change-history/grouping";
import { LineRow } from "@/features/change-history/LineRow";
import { openedChangeAddress } from "@/features/change-history/place";
import { RestoreDrawer } from "@/features/change-history/RestoreDrawer";
import { openAsTab } from "@/features/inbox/state";
import { revealUnfolding, useRevealUnfolding } from "@/features/reader/reading-position";
import { useKeptReading } from "@/features/reader/viewer/reading";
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
  const [open, setOpen] = useKeptReading(`commits:${line.id}`, false), { refs, folded } = gitOf(line), { row, ask } = useRevealUnfolding<HTMLDivElement>(open);
  const rows = (entries: readonly HistoryEntry[]) => entries.map(entry => <GitRef key={entry.target.id} entry={entry} asLine group={undefined} onOpenView={openAsTab} />);
  return <>{rows(refs)}
    {folded.length > 0 && <li className="ps-6"><div ref={row}><MoreLine data-change-commits label={t(open ? "runs.commitsHide" : "runs.commits", { count: folded.length })} open={open} onClick={() => { ask(); setOpen(!open); }} /></div>
      <DisclosureBody open={open} release><ul className={ROWS}>{rows(folded)}</ul></DisclosureBody></li>}</>;
}

/** A change, opened under its line once what it shows is read. */
function ChangeLine({ line, shown, reveal, dated, onOpen, onRevealed, goTo, ...context }: {
  line: HistoryLine; /** The change that stands open under it. */ shown: number | undefined;
  /** Whether the press that asked for it is still to bring it into view. */ reveal: boolean;
  dated: boolean; onOpen: (seq: number | undefined) => void; onRevealed: () => void; goTo: (seq: number) => void;
} & ActionContext) {
  const row = useRef<HTMLLIElement>(null);
  const { entry } = line, open = shown !== undefined, chosen = line.entries.find(each => each.seq === shown) ?? entry;
  // The row cuts a long name short. One that is on the page already is not named again.
  const named = !isShownThing(entry.target, context);
  const opening = useOpening(open), reveals = opening.shown && reveal;
  useEffect(() => {
    if (!reveals) return;
    revealUnfolding(row.current!.querySelector<HTMLElement>("[data-change-line]")!);
    onRevealed();
  }, [reveals]);
  return <li ref={row} className={LIST_BOX}>
    <LineRow line={line} dated={dated} inAutomation={context.shownAutomation} inTask={context.inTask} end={opening.mark} aria-expanded={open} aria-busy={opening.busy || undefined} data-active={open || undefined} onClick={() => onOpen(open ? undefined : entry.seq)} />
    <OpeningBody opening={opening} swap=""><div className="py-2 ps-6 pb-4">
      {followsFiles(entry) ? <FollowedRowDetail entry={entry} named={named} group={undefined} {...context} />
        : <ChangeHistoryRowDetail named={named} shown={chosen === entry ? [...line.entries].reverse() : [chosen]} relatedEntries={[]} onSelectEntry={goTo} {...context} />}
    </div></OpeningBody>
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
  const [open, setOpen] = useKeptReading<Readonly<Record<string, number | undefined>>>(`changes:${target ?? ""}`, {}), [all, setAll] = useKeptReading(`changes:${target ?? ""}:all`, whole);
  // The line whose press is still to bring what it opened into view: once for a press, so drawn anew it stays where it is read.
  const [revealing, setRevealing] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [restore, setRestore] = useState<{ request: HistoryRestoreInput; anchor: HistoryEntry } | null>(null);
  const openAt = (id: string, seq: number | undefined) => { setOpen({ ...open, [id]: seq }); setRevealing(seq === undefined ? null : id); };
  /** Goes on to a change another one names: under its own line, or in the change history where it is not among these. */
  const goTo = (seq: number) => {
    const line = lines.find(({ seqs }) => seqs.has(seq));
    if (!line) return openAsTab(openedChangeAddress({ seq, changes: {} }));
    // First its row is there and in view, then what stands open under it is brought in: that moves on from where the row is.
    flushSync(() => { setAll(true); setOpen({ ...open, [line.id]: seq }); });
    const row = root.current?.querySelector<HTMLElement>(`[data-change-line="${line.entry.seq}"][aria-expanded]`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
    setRevealing(line.id);
  };
  const rest = lines.length - FIRST, folds = !whole && rest > 1;
  const context = { onOpenView: openAsTab, shownAutomation: automation, shownTarget: target, inTask: task,
    onRequestRestore: (request: HistoryRestoreInput, anchor: HistoryEntry) => setRestore({ request, anchor }) };
  const rows = (some: readonly HistoryLine[], after = false) => <ul className={cn(ROWS, after && "border-t border-line")}>{some.map(line => isGit(line) ? <GitLine key={line.id} line={line} />
    : <ChangeLine key={line.id} line={line} shown={open[line.id]} reveal={revealing === line.id} dated={whole} onOpen={seq => openAt(line.id, seq)} onRevealed={() => setRevealing(null)} goTo={goTo} {...context} />)}</ul>;
  return <div ref={root} data-change-lines className="@container/changes">
    {rows(folds ? lines.slice(0, FIRST) : lines)}
    {folds && <DisclosureBody open={all} release>{rows(lines.slice(FIRST), true)}</DisclosureBody>}
    {folds && <MoreLine data-change-lines-rest label={all ? t("automations:runs.fewer") : t("card.more", { count: rest })} open={all} onClick={() => setAll(!all)} />}
    <RestoreDrawer request={restore?.request ?? null} anchorEntry={restore?.anchor ?? null} onClose={() => setRestore(null)} onOpenView={openAsTab} shownAutomation={automation} />
  </div>;
}
