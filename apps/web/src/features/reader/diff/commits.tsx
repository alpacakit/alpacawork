import { useState } from "react";
import { useTranslation } from "react-i18next";
import { commitTitle, type ReportDiffCommits } from "@alpacawork/contract/report-diff";
import { Button } from "@/components/ui/button";
import { DisclosureChevron } from "@/components/ui/disclosure";
import { cn } from "@/lib/utils";

/** How many of a diff's commits its list shows before the rest are asked for. */
const FIRST = 10;
const day = (iso: string) => { const date = new Date(iso); return Number.isNaN(date.getTime()) ? "" : `${date.getMonth() + 1}/${date.getDate()}`; };

/** A diff's name for a person: its commits' title as written (in English as a rule), never cut in the middle of a word. */
export function DiffTitle({ title, className }: { title: string; className?: string }) {
  return <span data-diff-title="" title={title} className={cn("[overflow-wrap:anywhere] [word-break:normal]", className)}>{title}</span>;
}

/** "3 commits" beside a card's counts: its title names one piece of several. Nothing for one, which is the title. */
export function CommitCount({ commits }: { commits: ReportDiffCommits | null }) {
  const { t } = useTranslation("reader");
  return commits && commits.total > 1
    ? <span data-diff-commit-count="" className="text-xs text-muted tabular-nums">{t("diffCard.commits", { count: commits.total })}</span> : null;
}

/** "3 commits ⌄" in a diff's head: its commits, folded until pressed. Nothing for one. */
export function CommitsToggle({ commits, open, onToggle, className }: { commits: ReportDiffCommits | null; open: boolean; onToggle: () => void; className?: string }) {
  const { t } = useTranslation("reader");
  if (!commits || commits.total <= 1) return null;
  return <Button variant="quiet" size="note" aria-expanded={open} onClick={onToggle} data-diff-commits-toggle=""
    className={cn("shrink-0 tabular-nums", className)}>
    {t("diffCard.commits", { count: commits.total })}<DisclosureChevron open={open} /></Button>;
}

/**
 * A diff's commits, newest first, each whole on its line with its day: the first few, the rest when asked for. Those
 * its file did not keep (only counted) are said to be left out.
 */
export function CommitList({ commits }: { commits: ReportDiffCommits }) {
  const { t } = useTranslation("reader");
  const [all, setAll] = useState(false);
  const shown = all ? commits.list : commits.list.slice(0, FIRST);
  const left = commits.total - commits.list.length;
  return <div data-diff-commits="" className="flex flex-col gap-1 border-t border-line py-1">
    <ol className="m-0 max-h-[38vh] list-none overflow-y-auto p-0">
      {shown.map(commit => <li key={commit.sha} className="flex items-baseline gap-3 py-1 text-sm">
        <span className="min-w-0 flex-1 text-ink [overflow-wrap:anywhere] [word-break:normal]">{commitTitle(commit.subject)}</span>
        <span className="shrink-0 text-xs text-muted tabular-nums">{day(commit.date)}</span></li>)}
      {(all || commits.list.length <= FIRST) && left > 0 && <li className="py-1 text-xs text-muted">{t("diffCard.olderCommits", { count: left })}</li>}
    </ol>
    {!all && commits.list.length > FIRST && <Button variant="quiet" size="note" onClick={() => setAll(true)}
      className="-ms-2 self-start">
      {t("diffCard.moreCommits", { count: commits.list.length - FIRST })}</Button>}
  </div>;
}
