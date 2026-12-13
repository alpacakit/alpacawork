import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useInfiniteQuery } from "@tanstack/react-query";
import { deliverableFrame, deliverablePartPath, fileFormat } from "@alpacawork/contract";
import { commandRoute } from "@alpacawork/contract/command-path";
import { useWorkspaceInfo } from "@/data/queries";
import { api } from "@/data/resources";
import { calendarDays, formatCalendarDate, formatClock } from "@/domain/time";
import { Icon } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { historyPage, useDeliverableRead } from "./deliverable-data";

function VersionThumb({ id, version }: { id: string; version: number }) {
  const read = useDeliverableRead(deliverableFrame, { id, version: String(version) });
  const part = read.data?.parts.find(p => p.role === "whole" && p.path && fileFormat(p.path)?.kind === "image");
  return <span className="grid h-9 w-11 shrink-0 place-items-center overflow-hidden rounded-sm bg-bg text-muted">
    {part ? <img alt="" className="size-full object-cover" src={deliverablePartPath(id, version, part.label)} /> : <Icon name="file" />}
  </span>;
}

export function VersionJournal({ id, selected, onSelect }: { id: string; selected: number; onSelect: (n: number) => void }) {
  const { t, i18n } = useTranslation("reader");
  const root = useWorkspaceInfo(info => info.root);
  const history = useInfiniteQuery({
    queryKey: ["deliverables", root, id, "history"],
    initialPageParam: 0, enabled: !!root,
    queryFn: ({ pageParam, signal }) => {
      const search = new URLSearchParams({ id, versions: "true", limit: "50" });
      if (pageParam) search.set("before", String(pageParam));
      return api.request(commandRoute("deliverable/get") + "?" + search, historyPage, signal);
    },
    getNextPageParam: page => page.length && page.at(-1)!.number > 1 ? page.at(-1)!.number : undefined,
  });
  const [open, setOpen] = useState<string>();
  const days = calendarDays(history.data?.pages.flat() ?? [], row => Date.parse(row.created_at));
  const active = open ?? days.find(d => d.rows.some(r => r.number === selected))?.key ?? days[0]?.key;
  return <aside aria-label={t("deliverable.history")} className="max-h-[65vh] overflow-y-auto border-r border-rule pr-4 narrow:mt-4 narrow:max-h-80 narrow:border-t narrow:border-r-0 narrow:pr-0">
    {history.error && <p>{history.error.message}</p>}
    {days.map(day => <div key={day.key} className="border-b border-rule">
      <button type="button" aria-expanded={active === day.key} onClick={() => setOpen(active === day.key ? "" : day.key)}
        className="flex min-h-11 w-full items-center justify-between gap-2 text-left text-sm font-semibold">
        <span>{formatCalendarDate(day.at, Date.now(), i18n.language)}</span>
        <span className="flex items-center gap-1 font-normal tabular-nums text-muted">{day.rows.at(-1)!.number}–{day.rows[0]!.number}<Icon name={active === day.key ? "down" : "right"} /></span>
      </button>
      {active === day.key && <ol className="m-0 mb-2 list-none border-l border-rule pl-2">{day.rows.map(row => <li key={row.number}>
        <button type="button" aria-pressed={selected === row.number} onClick={() => onSelect(row.number)}
          className={cn("flex min-h-11 w-full items-center gap-2 border-l-2 p-1.5 text-left hover:bg-hover",
            selected === row.number ? "border-ink bg-hover" : "border-transparent")}>
          <VersionThumb id={id} version={row.number} /><span className="min-w-0">
            <span className="flex items-baseline gap-2 text-sm"><b>{t("deliverable.version", { n: row.number })}</b><time className="text-xs text-muted">{formatClock(row.created_at)}</time></span>
            <span className="block truncate text-xs text-muted" title={row.change ?? undefined}>{row.change}</span></span>
        </button></li>)}</ol>}
    </div>)}
    {history.hasNextPage && <Button variant="quiet" className="min-h-11" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>{t("deliverable.older")}</Button>}
  </aside>;
}
