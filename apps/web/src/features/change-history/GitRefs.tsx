import type { HistoryEntry } from "@alpacawork/contract";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DisclosureBody, MoreLine } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { LIST_BOX, LIST_GROUND, ROW_COVER } from "@/components/ui/list-row";
import { useFirstWait, useReadLine } from "@/components/ui/read-line";
import { deliverableAddress } from "@/domain/viewer-target";
import { cn } from "@/lib/utils";
import type { ActionContext } from "./ChangeActions";
import { useChangeFiles } from "./data";
import { EntryFiles } from "./EntryFiles";
import { actionLabel, formatEntryClock, KIND_ICON } from "./format";
import { followsFiles, gitRefId } from "./grouping";
import { LINE_GRID, LINE_GRID_ENDED, LINE_UNDER, LineEnd, lineName, lineTime } from "./LineRow";

/** How many references are listed before the rest is folded. */
const REFS = 6;

type Place = { group: number | undefined } & Pick<ActionContext, "onOpenView">;

/**
 * The pull requests and commits one line stands for, each by its title. A press goes to its page, as there is nothing
 * more to read of it here; one whose files are kept unfolds them. `opened`: the one asked for, never left in the fold.
 */
export function GitRefs({ refs, opened, ...place }: { refs: readonly HistoryEntry[]; opened: string } & Place) {
  const { t } = useTranslation("changes");
  const [whole, setWhole] = useState(() => refs.findIndex(({ target }) => target.id === opened) >= REFS);
  return <div data-change-git-refs>
    <ul aria-label={t("detail.gitRefs")} className="m-0 list-none p-0">
      {(whole ? refs : refs.slice(0, REFS)).map((ref) => <GitRef key={ref.target.id} entry={ref} alone={refs.length === 1} {...place} />)}
    </ul>
    {refs.length > REFS && <MoreLine label={t("card.more", { count: refs.length - REFS })} open={whole} onClick={() => setWhole(!whole)} />}
  </div>;
}

/** `alone`: the only one listed, whose files stand open. `asLine`: among the lines of other changes, in their columns, on a page that lists the deliverables by themselves. */
export function GitRef({ entry, alone = false, asLine = false, group, onOpenView }: { entry: HistoryEntry; alone?: boolean; asLine?: boolean } & Place) {
  const { t } = useTranslation("changes");
  const { url, merged, titled } = entry.git!, deliverable = asLine ? null : entry.git!.deliverable, files = !!entry.files, id = gitRefId(entry);
  const [open, setOpen] = useState(alone);
  const line = useReadLine(open, useFirstWait(open, !useChangeFiles(entry.seq, group, open && files).isPending));
  const became = merged ? t("gitStatus.merged") : entry.action === "referenced" ? null : actionLabel(t, entry.action);
  const about = [titled && entry.action !== "uncommitted" && id, became].filter(Boolean).join(" · "), under = !!about || !!deliverable;
  const name = <span dir="auto" title={asLine ? entry.title : undefined} className={asLine ? "truncate" : "wrap-anywhere"}>{entry.title}</span>;
  const press = cn("min-w-0 text-start text-ink", asLine && lineName(under));
  const does = files ? line.mark : url && <Icon name="externalLink" className="size-3.5 text-muted" />;
  return <li data-change-git-ref={entry.seq} className={LIST_BOX}>
    <div className={cn("relative", asLine ? [LINE_GRID, LINE_GRID_ENDED] : "grid grid-cols-[minmax(0,1fr)_auto_--spacing(3.5)] items-baseline gap-x-2 gap-y-0.5 py-2 text-sm", (files || url) && [LIST_GROUND, "active:[--row-ground:var(--press)]"])}>
      {asLine && <span className="lead h-lh self-start text-sm text-soft"><Icon name={KIND_ICON.git} className="size-3.5" /></span>}
      {files ? <button type="button" aria-expanded={open} aria-busy={line.busy || undefined} onClick={() => setOpen(!open)} className={cn(press, ROW_COVER, "cursor-pointer")}>{name}</button>
        : url ? <a data-change-git-url href={url} target="_blank" rel="noreferrer" className={cn(press, ROW_COVER, "no-underline")}>{name}</a>
        : <span className={press}>{name}</span>}
      <span className={asLine ? lineTime(under) : "text-xs text-soft tabular-nums"}>{formatEntryClock(entry.at)}</span>
      {asLine ? <LineEnd>{does}</LineEnd> : <span className="flex h-lh items-center justify-center self-start *:me-0">{does}</span>}
      {under && <span className={cn("tabular-nums", asLine ? LINE_UNDER : "col-start-1 flex flex-wrap items-baseline gap-x-3 text-xs text-soft")}>
        {about && <span>{about}</span>}
        {deliverable && <Button type="button" variant="ref" data-change-git-deliverable={deliverable.id} className="touch-target relative z-1 text-soft"
          onClick={() => onOpenView(deliverableAddress(deliverable.id, { version: deliverable.version, part: deliverable.part }))}>{t("detail.openDeliverable")}</Button>}
      </span>}
    </div>
    {files && <DisclosureBody open={line.shown} release swap=""><div className="flex flex-col gap-2 pb-3">
      <EntryFiles entry={entry} group={group} times={followsFiles(entry)} />
      {url && <a href={url} target="_blank" rel="noreferrer" className="inline-link self-start text-xs">{id}</a>}
    </div></DisclosureBody>}
  </li>;
}
