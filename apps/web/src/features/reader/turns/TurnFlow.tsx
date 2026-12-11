import { Fragment, memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { TurnSeat, TurnWork } from "@alpacawork/contract";
import { runPhaseKey } from "@alpacawork/contract";
import { AgentMark } from "@/components/ui/agent-mark";
import { Icon } from "@/components/ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { reducedMotion } from "@/lib/motion";
import { useNarrow } from "@/state/view-store";
import { flowParticipants } from "@/domain/flow-participants";
import { seatsOfWork, workItems } from "@/domain/history-turns";
import type { HistoryRow } from "@/domain/history-rows";
import { conversationBySeat, workRows, type WorkRow } from "@/domain/work-rows";
import { flowSizes } from "@/domain/turn-flow-layout";
import { keepPressedRow, noteExplicitScroll } from "../reading-position";
import { lightRow } from "../scroll-report";
import { Narrowing } from "./Narrowing";
import { SeatNames, WorkDetailRow, type SeatName, type WorkReading } from "./TurnJob";
import { ResultTag, SeatMark, seatModel, useTurnWords, WorkingTag } from "./turn-words";
import { TurnFlowGraph, type FlowColumn, type GraphFocus } from "./TurnFlowGraph";

type Attention = { row: string } | { seat: string };
const touches = (row: WorkRow, seat: string) => row.seat === seat || row.to === seat;
const jobOf = (row: WorkRow) => row.kind === "note" ? row.note.of === "note" ? null : row.note.job : row.job;

/** The work's events and execution intervals share a timeline, by the people who did the work. */
export const TurnFlow = memo(function TurnFlow({ work: told, records, named, task, taskId, turnKey, onFollow, surface = "history", openRows, onRowOpenChange }: {
  work: TurnWork; records: readonly HistoryRow[]; named: string | null; task: WorkReading["task"]; taskId: string; turnKey: string; onFollow: WorkReading["onFollow"];
  surface?: WorkReading["surface"]; openRows?: ReadonlySet<string>; onRowOpenChange?: (rowKey: string, open: boolean) => void;
}) {
  const { t, role, length } = useTurnWords();
  const narrow = useNarrow();
  const [oldFirst, setOldFirst] = useState(false), [filter, setFilter] = useState("");
  const [attention, setAttention] = useState<Attention | null>(null);
  const [available, setAvailable] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const node = root.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => { if (entry?.contentRect.width) setAvailable(Math.floor(entry.contentRect.width)); });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const work = useMemo(() => flowParticipants(seatsOfWork(told, records)), [told, records]);
  const allRows = useMemo(() => {
    const endings = new Set(work.jobs.flatMap(job => job.ending ? [runPhaseKey(job.ending.run, "finished")] : []));
    const visible = records.filter(({ report }) => report.kind !== "run_end" || report.author?.kind !== "member" || !endings.has(report.key));
    return workRows(workItems(work, visible), work);
  }, [work, records]);
  const marks = useMemo(() => conversationBySeat(work), [work]);
  const bySeat = useMemo(() => new Map(work.seats.map(seat => [seat.key, seat])), [work.seats]);
  const byJob = useMemo(() => new Map(work.jobs.map(job => [job.id, job])), [work.jobs]);
  const firstRequests = useMemo(() => {
    const seen = new Set<string>();
    return new Set(allRows.flatMap(row => {
      if (row.kind !== "request" || !row.to || seen.has(row.to)) return [];
      seen.add(row.to);
      return [row.key];
    }));
  }, [allRows]);
  const columns = useMemo(() => {
    const here = new Set([...allRows.flatMap(row => [row.seat, row.to]), ...work.working.map(span => span.seat)]);
    const members = work.seats.filter(seat => seat.role === "member" && here.has(seat.key));
    const owners = work.seats.filter(seat => seat.role === "owner" && here.has(seat.key));
    return work.seats.filter(seat => here.has(seat.key)).map((seat): FlowColumn => {
      const number = seat.role === "member" && members.length > 1 ? members.indexOf(seat) + 1 : undefined;
      const spans = work.working.filter(span => span.seat === seat.key);
      const label = number !== undefined ? t("turns.flow.member", { number })
        : seat.role === "owner" && owners.length > 1 ? `${role(seat)} ${owners.indexOf(seat) + 1}` : role(seat);
      return { seat, number, label,
        since: spans.find(span => span.to === null)?.from, last: spans.at(-1)?.to ?? undefined };
    });
  }, [allRows, work, t]); // The role formatter changes with the translation function.
  const names = useMemo(() => new Map(columns.map(column => [column.seat.key, { label: column.label, ordinal: column.number }])), [columns]);
  const seatName = useCallback((seat: TurnSeat): SeatName | null => names.get(seat.key) ?? null, [names]);

  const rows = useMemo(() => allRows.filter(row => filter === "@jobs" ? row.kind === "request" || row.kind === "report" || jobOf(row) !== null : !filter || touches(row, filter)), [allRows, filter]);
  const visibleColumns = useMemo(() => {
    if (!filter) return columns;
    const here = new Set(rows.flatMap(row => [row.seat, row.to]));
    return columns.filter(({ seat }) => seat.key === filter || here.has(seat.key));
  }, [columns, filter, rows]);
  const count = visibleColumns.length;
  const size = narrow ? count > 6 ? flowSizes.tight : flowSizes.dense : count > 8 ? flowSizes.dense : flowSizes.wide;
  // Gracefully compress the track for turns with unusually many simultaneous participants.
  const budget = (available || (narrow ? 320 : 550)) * (narrow ? .46 : .53);
  const pitch = Math.min(size.pitch, Math.max(1, (budget - 2 * size.inset) / Math.max(1, count - 1)));
  const width = count ? 2 * size.inset + (count - 1) * pitch : 0;
  const live = visibleColumns.some(column => column.since);
  const active = visibleColumns.filter(({ seat, since }) => since && (seat.role === "member" || seat.role === "child")).length;
  const tallies = { adopted: 0, sentBack: 0, dropped: 0 };
  for (const row of rows) if (row.kind === "report" && row.result && row.result.kind !== "held") tallies[row.result.kind]++;
  const orders = allRows.length > 3;
  const jobsFilter = allRows.some(row => row.kind === "request" || row.kind === "report") && allRows.some(row => !jobOf(row));
  const choices = columns.filter(({ seat }) => rows.length !== 0 && (seat.key === filter || allRows.some(row => !touches(row, seat.key))));
  const read = useMemo(() => ({ task, taskId, turnKey, onFollow, surface }), [task, taskId, turnKey, onFollow, surface]);
  const ordered = useMemo(() => oldFirst ? rows : [...rows].reverse(), [oldFirst, rows]);
  const focus = useMemo(() => focusOf(rows, attention), [rows, attention]);

  /** Keep the controls under the pointer when the list below them changes. */
  const hold = () => {
    const el = root.current, area = el?.closest<HTMLElement>("[data-reader-content]"), head = el?.querySelector("[data-lane-head]");
    if (!el || !area || !head) return;
    const past = el.getBoundingClientRect().top - head.getBoundingClientRect().top;
    if (past < 0) { area.scrollTop += past; noteExplicitScroll(area); }
    keepPressedRow(el);
  };
  const choose = (next: string) => { hold(); setAttention(null); setFilter(next); };
  const jump = useCallback((id: string, kind?: "report") => {
    const escaped = CSS.escape(id);
    const find = () => root.current?.querySelector<HTMLElement>(kind === "report" ? `[data-flow-row="report:${escaped}"]`
      : `[data-turn-job="${escaped}"], [data-turn-piece="${escaped}"]`);
    if (!find()) setFilter("");
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const row = find(), container = row?.closest<HTMLElement>("[data-reader-content]"), area = container?.getBoundingClientRect();
      if (!row || !container || !area) return;
      const at = row.getBoundingClientRect();
      if (at.top < area.top + 80 || at.top > area.bottom - 160) {
        noteExplicitScroll(container);
        row.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
      }
      lightRow(row);
    }));
  }, []);

  const now = live && <li data-flow-now className="flow-now text-xs"><span>{t("turns.flow.now")}</span></li>;
  return <div ref={root} data-turn-flow className="turn-lines @container px-4 pb-3 narrow:px-3" style={{
    "--lane-pitch": `${pitch}px`, "--lane-inset": `${size.inset}px`, "--turn-track": `${width}px`, "--flow-bar": `${size.bar}px`,
  } as CSSProperties} onPointerLeave={() => setAttention(null)}>
    {count > 1 || orders || choices.length > 1 || jobsFilter || filter || active > 0 || Object.values(tallies).some(Boolean)
      ? <div data-lane-head className="lane-head flow-head text-xs -mx-4 border-y border-line px-4 narrow:-mx-3 narrow:px-3">
        {(active > 0 || Object.values(tallies).some(Boolean)) && <div data-flow-summary className="col-span-full flex flex-wrap items-center gap-1.5 pt-1.5">
          {active > 0 && <span className="flow-working-label text-xs"><span aria-hidden className="flow-working-bar" />{t("turns.head.working")} {active}</span>}
          {Object.entries(tallies).map(([kind, total]) => total > 0 && <ResultTag key={kind} kind={kind as keyof typeof tallies} count={total} />)}
        </div>}
        <Heads columns={visibleColumns} all={columns} {...{ narrow, filter, focus, choose }} setAttention={setAttention} />
        <span data-lane-controls className="col-start-2 flex max-w-full min-w-0 items-center justify-self-end gap-x-2">
          {orders && <button type="button" data-flow-order onClick={() => { hold(); setOldFirst(!oldFirst); }} aria-label={t(oldFirst ? "turns.order.toNew" : "turns.order.toOld")}
            className="flex min-h-8 flex-none items-center gap-1 rounded-sm whitespace-nowrap text-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-ink narrow:min-h-11">
            {t(oldFirst ? "turns.order.old" : "turns.order.new")}<Icon name="swap" className="size-3.5 rotate-90" />
          </button>}
          {(jobsFilter || filter || !narrow && choices.length > 1) &&
            <Narrowing aria-label={t("turns.filter.label")} value={filter} onChange={event => choose(event.target.value)} clear={() => choose("")} clearLabel={t("turns.filter.clear")}>
              <option value="">{t("turns.filter.all")}</option>
              {(jobsFilter || filter === "@jobs") && <option value="@jobs">{t("turns.filter.jobs")}</option>}
              {choices.map(({ seat, label }) => <option key={seat.key} value={seat.key}>{label}</option>)}
            </Narrowing>}
        </span>
      </div> : <div aria-hidden className="-mx-4 border-t border-line narrow:-mx-3" />}
    {ordered.length || live ? <SeatNames.Provider value={seatName}>
      <div ref={setHost} className="relative isolate">
        <ol className="m-0 list-none p-0" onPointerOver={event => {
          if (event.pointerType === "touch") return;
          if ((event.target as Element).closest("[data-flow-conversation]")) return;
          const row = (event.target as Element).closest<HTMLElement>("[data-flow-row]")?.dataset.flowRow;
          setAttention(current => row ? current && "row" in current && current.row === row ? current : { row } : null);
        }} onFocus={event => {
          const row = (event.target as Element).closest<HTMLElement>("[data-flow-row]")?.dataset.flowRow;
          if (row) setAttention({ row });
        }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setAttention(null); }}>
          {!oldFirst && now}
          {ordered.map((row, index) => {
            const before = ordered[index - 1];
            const gap = before ? Math.abs(Date.parse(row.at) - Date.parse(before.at)) : 0;
            const sender = bySeat.get(row.seat ?? ""), receiver = bySeat.get(row.to ?? "");
            return <Fragment key={row.key}>
              <li role="presentation" data-flow-hit-slot={row.key} />
              {gap >= 600000 && <li className="flow-gap text-xs"><span>{t("turns.flow.gap", { duration: length(gap) })}</span></li>}
              <WorkDetailRow row={row} sender={sender} receiver={receiver} home={row.kind === "report" ? sender?.task ?? taskId : taskId}
                named={row.kind === "record" && named === row.row.key} reading={read} emphasized={focus?.rows.has(row.key)}
                firstRequest={firstRequests.has(row.key)} prior={row.kind === "request" && row.previous ? bySeat.get(row.previous.seat) : undefined}
                judge={row.kind === "report" ? bySeat.get(row.result?.judge ?? "") : undefined}
                open={openRows ? openRows.has(row.key) : undefined} onOpenChange={onRowOpenChange} jump={jump}
                canJump={row.kind === "request" ? !!row.previous?.report : row.kind === "report" ? !!row.result?.next : row.kind === "note" ? false : byJob.has(row.verdict?.next?.job ?? "")} />
            </Fragment>;
          })}
          {oldFirst && now}
          <li role="presentation" data-flow-hit-slot="" />
        </ol>
        <TurnFlowGraph {...{ host, marks, size, width, pitch, focus, narrow }} rows={ordered} columns={visibleColumns} spans={work.working} later={oldFirst ? 1 : -1} />
      </div>
    </SeatNames.Provider> : <p className="m-0 py-2 text-soft">{t("turns.nothing")}</p>}
  </div>;
});

function focusOf(rows: readonly WorkRow[], attention: Attention | null): GraphFocus | null {
  if (!attention) return null;
  if ("seat" in attention) {
    const linked = rows.filter(row => touches(row, attention.seat));
    return { rows: new Set(linked.map(row => row.key)), seats: new Set([attention.seat, ...linked.flatMap(row => [row.seat, row.to].filter(key => key !== null))]) };
  }
  const row = rows.find(row => row.key === attention.row);
  if (!row || row.kind === "note" || row.kind === "record" && (!row.to || row.seat === row.to) && !row.job) return null;
  const job = jobOf(row);
  const linked = new Set(job ? [job.id] : []);
  // Follow only the persisted send-back links, including links across participants.
  const neighbors = new Map<string, Set<string>>();
  for (const each of rows) {
    const other = each.kind === "request" ? each.previous : each.kind === "report" ? each.result?.next : null;
    if (!other || each.kind !== "request" && each.kind !== "report") continue;
    for (const [from, to] of [[each.job.id, other.id], [other.id, each.job.id]] as const) {
      const connections = neighbors.get(from) ?? new Set<string>();
      connections.add(to);
      neighbors.set(from, connections);
    }
  }
  for (const id of linked) for (const next of neighbors.get(id) ?? []) linked.add(next);
  const related = rows.filter(other => other === row || linked.has(jobOf(other)?.id ?? ""));
  return { rows: new Set(related.map(each => each.key)), seats: new Set(related.flatMap(each => [each.seat, each.to].filter(key => key !== null))) };
}

function Heads({ columns, all, narrow, filter, focus, choose, setAttention }: {
  columns: readonly FlowColumn[]; all: readonly FlowColumn[]; narrow: boolean; filter: string; focus: GraphFocus | null;
  choose: (key: string) => void; setAttention: (target: Attention | null) => void;
}) {
  const { t, clock } = useTurnWords();
  const [opened, setOpened] = useState(false);
  if (columns.length < 2 && !filter) return null;
  const mark = ({ seat, number }: FlowColumn) => number === undefined ? <SeatMark role={seat.role} /> : <span>{number}</span>;
  const strip = columns.map((column, index) => {
    const { seat, label, since, last } = column, model = seatModel(seat);
    const at = { left: `calc(var(--lane-inset) + var(--lane-pitch) * ${index})` };
    const appearance = { className: "flow-seat text-micro", style: at, "data-live": !!since || undefined };
    const description = [label, model, column.seat.aim, since ? `${t("turns.head.working")} · ${clock(since)}` : last ? clock(last) : null].filter(Boolean).join(" · ");
    const inner = <>
      {!narrow && columns.length <= 8 && <span className="flex h-3.5 items-center">{seat.agent && <AgentMark name={seat.agent} model={seat.modelId ?? undefined} className="size-3.5" />}</span>}
      <span className={focus && !focus.seats.has(seat.key) && seat.role !== "owner" ? "flow-dim" : undefined}>{mark(column)}{since && <i className="flow-head-bar" />}</span>
    </>;
    return narrow ? <span key={seat.key} {...appearance} aria-hidden>{inner}</span>
      : <button type="button" key={seat.key} {...appearance} data-lane-mark-of={seat.key}
        aria-label={label} aria-pressed={filter === seat.key} title={description}
        onPointerEnter={() => setAttention({ seat: seat.key })} onPointerLeave={() => setAttention(null)}
        onFocus={() => setAttention({ seat: seat.key })} onBlur={() => setAttention(null)}
        onClick={() => choose(filter === seat.key ? "" : seat.key)}>{inner}</button>;
  });
  if (!narrow) return <span className="flow-seats">{strip}</span>;
  return <Popover open={opened} onOpenChange={setOpened}>
    <PopoverTrigger type="button" aria-label={t("turns.flow.participants")} className="flow-seats flow-participants">{strip}</PopoverTrigger>
    <PopoverContent className="max-h-[60dvh] p-1" data-flow-participants>
      <button type="button" className="flow-participant text-xs" onClick={() => { choose(""); setOpened(false); }}>{t("turns.filter.all")}</button>
      {all.map(column => {
        const { seat, label, since, last } = column;
        return <button key={seat.key} type="button" aria-pressed={filter === seat.key} className="flow-participant text-xs" onClick={() => { choose(seat.key); setOpened(false); }}>
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 font-semibold">{mark(column)}
            {seat.agent && <AgentMark name={seat.agent} model={seat.modelId ?? undefined} />}
            {label}<span className="min-w-0 wrap-anywhere font-normal text-soft">{seatModel(seat)}</span>
            {since ? <WorkingTag since={since} /> : last && <time dateTime={last} className="ml-auto text-soft">{clock(last)}</time>}</span>
          {seat.aim && <span className="block truncate text-soft">{seat.aim}</span>}
        </button>;
      })}
    </PopoverContent>
  </Popover>;
}
