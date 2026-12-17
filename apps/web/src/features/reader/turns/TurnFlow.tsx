import { Fragment, memo, useCallback, useMemo, useRef, useState, type CSSProperties } from "react";
import type { TurnSeat, TurnWork } from "@alpacawork/contract";
import { runPhaseKey } from "@alpacawork/contract";
import { AgentMark } from "@/components/ui/agent-mark";
import { Icon } from "@/components/ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { reducedMotion } from "@/lib/motion";
import { useWidthBucket } from "@/lib/element-width";
import { useNarrow } from "@/state/view-store";
import { flowParticipants } from "@/domain/flow-participants";
import { seatsOfWork, workItems } from "@/domain/history-turns";
import type { HistoryRow } from "@/domain/history-rows";
import { conversationBySeat, workRows, type ConversationMark, type WorkRow } from "@/domain/work-rows";
import { flowSizes, workingAmong } from "@/domain/turn-flow-layout";
import { keepPressedRow, noteExplicitScroll } from "../reading-position";
import { useRestoringReading } from "../reading-restoration";
import { lightRow } from "../scroll-report";
import { SeatNames, WorkDetailRow, type SeatName, type WorkReading } from "./TurnJob";
import { SeatMark, seatModel, useTurnWords, WorkingTag } from "./turn-words";
import { TurnFlowTrack, type FlowColumn, type GraphFocus } from "./TurnFlowGraph";
import { ConversationSummary } from "./TurnConversation";

type Attention = { row: string } | { seat: string };
const touches = (row: WorkRow, seat: string) => row.seat === seat || row.to === seat;
const jobOf = (row: WorkRow) => row.kind === "note" ? row.note.of === "note" ? null : row.note.job : row.job;

/** The work's events and execution intervals share a timeline, by the people who did the work. */
export const TurnFlow = memo(function TurnFlow({ work: told, records, named, task, taskId, turnKey, onFollow, surface = "history",
  openRows, onRowOpenChange, oldFirst, onOldFirstChange, filter, onFilterChange }: {
  work: TurnWork; records: readonly HistoryRow[]; named: string | null; task: WorkReading["task"]; taskId: string; turnKey: string; onFollow: WorkReading["onFollow"];
  surface?: WorkReading["surface"]; openRows: ReadonlySet<string>; onRowOpenChange: (rowKey: string, open: boolean) => void;
  oldFirst: boolean; onOldFirstChange: (oldFirst: boolean) => void; filter: string; onFilterChange: (filter: string) => void;
}) {
  const { t, role, length } = useTurnWords();
  const narrow = useNarrow();
  const restoring = useRestoringReading(taskId);
  const [showAll, setShowAll] = useState(false);
  const [attention, setAttention] = useState<Attention | null>(null);
  const root = useRef<HTMLDivElement>(null);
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
  const spans = useMemo(() => filter ? workingAmong(work.working, rows) : work.working, [filter, rows, work.working]);
  const visibleColumns = useMemo(() => {
    if (!filter) return columns;
    const here = new Set(rows.flatMap(row => [row.seat, row.to]));
    return columns.filter(({ seat }) => seat.key === filter || here.has(seat.key));
  }, [columns, filter, rows]);
  const count = visibleColumns.length;
  const size = narrow ? count > 6 ? flowSizes.tight : flowSizes.dense : count > 8 ? flowSizes.dense : flowSizes.wide;
  // Gracefully compress the track for turns with unusually many simultaneous participants; stays constant while uncompressed.
  const pitch = useWidthBucket(
    root,
    (measured) => {
      const budget = (Math.floor(measured) || (narrow ? 320 : 550)) * (narrow ? .46 : .53);
      return Math.min(size.pitch, Math.max(1, (budget - 2 * size.inset) / Math.max(1, count - 1)));
    },
    { ignoreZero: true },
  );
  const width = count ? 2 * size.inset + (count - 1) * pitch : 0;
  const active = visibleColumns.filter(column => column.since).length;
  const seatMarks = visibleColumns.length > 1 || !!filter;
  const orders = allRows.length > 3;
  const jobsFilter = allRows.some(row => row.kind === "request" || row.kind === "report") && allRows.some(row => !jobOf(row));
  const choices = columns.filter(({ seat }) => allRows.length !== 0 && (seat.key === filter || allRows.some(row => !touches(row, seat.key))));
  const canFilter = jobsFilter || choices.length > 1 || !!filter;
  const read = useMemo(() => ({ task, taskId, turnKey, onFollow, surface }), [task, taskId, turnKey, onFollow, surface]);
  const ordered = useMemo(() => oldFirst ? rows : [...rows].reverse(), [oldFirst, rows]);
  const requiredCount = useMemo(() => {
    if (!openRows.size) return 0;
    let max = -1;
    for (let i = 0; i < ordered.length; i++) if (openRows.has(ordered[i]!.key)) max = i;
    return max + 1;
  }, [ordered, openRows]);
  const mountAll = named !== null || showAll || restoring;
  const focus = useMemo(() => focusOf(rows, attention), [rows, attention]);

  /** Keep the controls under the pointer when the list below them changes. */
  const hold = () => {
    const el = root.current, area = el?.closest<HTMLElement>("[data-reader-content]"), head = el?.querySelector("[data-lane-head]");
    if (!el || !area || !head) return;
    const past = el.getBoundingClientRect().top - head.getBoundingClientRect().top;
    if (past < 0) { area.scrollTop += past; noteExplicitScroll(area); }
    keepPressedRow(el);
  };
  const choose = (next: string) => { hold(); setAttention(null); setShowAll(false); onFilterChange(next); };
  const jump = useCallback((id: string, kind?: "report") => {
    const escaped = CSS.escape(id);
    const find = () => root.current?.querySelector<HTMLElement>(kind === "report" ? `[data-flow-row="report:${escaped}"]`
      : `[data-turn-job="${escaped}"], [data-turn-piece="${escaped}"]`);
    if (!find()) { onFilterChange(""); setShowAll(true); }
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
  }, [onFilterChange]);

  // Nothing went between anyone and nobody is at work: the list of who worked above it says all there is, so no empty
  // lanes and no word of their absence stand under it. Narrowed to nothing, it keeps its head, the way back to all.
  if (!allRows.length && !active) return null;
  return <div ref={root} data-turn-flow className="turn-lines @container px-4 pb-3 narrow:px-3" style={{
    "--lane-pitch": `${pitch}px`, "--lane-inset": `${size.inset}px`, "--turn-track": `${width}px`, "--flow-bar": `${size.bar}px`,
  } as CSSProperties} onPointerLeave={() => setAttention(null)}>
    {seatMarks || orders || canFilter
      ? <div data-lane-head className="lane-head flow-head text-xs -mx-4 border-y border-line px-4 narrow:-mx-3 narrow:px-3">
        {seatMarks && <LaneMarks columns={visibleColumns} narrow={narrow} focus={focus} setAttention={setAttention} />}
        {/* Offset the button's horizontal padding so the trailing icon aligns with the row chevrons. */}
        {(orders || canFilter) && <span className="col-start-2 -mr-2 flex max-w-full min-w-0 items-center justify-self-end gap-x-1">
          {orders && <button type="button" data-flow-order onClick={() => { hold(); setShowAll(false); onOldFirstChange(!oldFirst); }} aria-label={t(oldFirst ? "turns.order.toNew" : "turns.order.toOld")}
            className="flow-head-button flex-none text-soft">
            {t(oldFirst ? "turns.order.old" : "turns.order.new")}<Icon name="swap" className="size-3.5 rotate-90" />
          </button>}
          {canFilter && <FlowFilter filter={filter} jobsFilter={jobsFilter} choices={choices} all={columns} marks={marks} choose={choose} />}
        </span>}
      </div> : <div aria-hidden className="-mx-4 border-t border-line narrow:-mx-3" />}
    {ordered.length || active > 0 ? <SeatNames.Provider value={seatName}>
      <TurnFlowTrack {...{ marks, size, width, pitch, focus, narrow, spans, requiredCount }} rows={ordered} columns={visibleColumns}
        all={mountAll} later={oldFirst ? 1 : -1} resetKey={`${oldFirst ? 1 : -1}:${filter}`} nowLabel={active > 0 ? t("turns.flow.now") : null} seatMarks={seatMarks}
        onAttention={row => setAttention(current => row ? current && "row" in current && current.row === row ? current : { row } : null)}
        renderRow={(row, index) => {
          const before = ordered[index - 1];
          const gap = before ? Math.abs(Date.parse(row.at) - Date.parse(before.at)) : 0;
          const sender = bySeat.get(row.seat ?? ""), receiver = bySeat.get(row.to ?? "");
          return <Fragment>
            {gap >= 600000 && <li className="flow-gap text-xs"><span>{t("turns.flow.gap", { duration: length(gap) })}</span></li>}
            <WorkDetailRow row={row} sender={sender} receiver={receiver} home={row.kind === "report" ? sender?.task ?? taskId : taskId}
              named={row.kind === "record" && named === row.row.key} reading={read} emphasized={!!focus?.rows.has(row.key)}
              firstRequest={firstRequests.has(row.key)} prior={row.kind === "request" && row.previous ? bySeat.get(row.previous.seat) : undefined}
              judge={row.kind === "report" ? bySeat.get(row.result?.judge ?? "") : undefined}
              open={openRows.has(row.key)} onOpenChange={onRowOpenChange} jump={jump}
              canJump={row.kind === "request" ? !!row.previous?.report : row.kind === "report" ? !!row.result?.next : row.kind === "note" ? false : byJob.has(row.verdict?.next?.job ?? "")} />
          </Fragment>;
        }} />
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

const seatGlyph = ({ seat, number }: FlowColumn) => number === undefined ? <SeatMark role={seat.role} /> : <span>{number}</span>;

/** Column legend aligned over the timeline lanes; desktop hover highlights the lane without duplicating filter controls. */
function LaneMarks({ columns, narrow, focus, setAttention }: {
  columns: readonly FlowColumn[]; narrow: boolean; focus: GraphFocus | null;
  setAttention: (target: Attention | null) => void;
}) {
  const { t, clock } = useTurnWords();
  const withAgentMarks = !narrow && columns.length <= 8;
  return <span className="flow-seats" aria-hidden={narrow || undefined}>
    {columns.map((column, index) => {
      const { seat, label, since, last } = column, model = seatModel(seat);
      const at = { left: `calc(var(--lane-inset) + var(--lane-pitch) * ${index})` };
      const description = !narrow ? [label, model, seat.aim, since ? `${t("turns.head.working")} · ${clock(since)}` : last ? clock(last) : null].filter(Boolean).join(" · ") : undefined;
      return <span key={seat.key} className="flow-seat text-micro" style={at} data-lane-mark-of={seat.key} data-live={!!since || undefined}
        title={description}
        onPointerEnter={narrow ? undefined : event => { if (event.pointerType !== "touch") setAttention({ seat: seat.key }); }}
        onPointerLeave={narrow ? undefined : () => setAttention(null)}>
        {withAgentMarks && seat.agent && <span className="flow-seat-agent"><AgentMark name={seat.agent} model={seat.modelId ?? undefined} className="size-2.5" /></span>}
        <span className={focus && !focus.seats.has(seat.key) && seat.role !== "owner" ? "flow-dim" : undefined}>{seatGlyph(column)}{since && <i className="flow-head-bar" />}</span>
      </span>;
    })}
  </span>;
}

/** Single entry point for filtering the flow across desktop and mobile: everything, requests & results, or any participant. */
function FlowFilter({ filter, jobsFilter, choices, all, marks, choose }: {
  filter: string; jobsFilter: boolean; choices: readonly FlowColumn[]; all: readonly FlowColumn[];
  marks: ReadonlyMap<string, ConversationMark[]>; choose: (key: string) => void;
}) {
  const { t, clock } = useTurnWords();
  const [opened, setOpened] = useState(false);
  const selected = filter === "@jobs" ? t("turns.filter.jobs") : all.find(column => column.seat.key === filter)?.label ?? t("turns.filter.all");
  const pick = (next: string) => { choose(next); setOpened(false); };
  return <span className="inline-flex min-w-0 max-w-full items-center">
    <Popover open={opened} onOpenChange={setOpened}>
      <PopoverTrigger type="button" data-flow-filter aria-label={t("turns.filter.label")}
        className={`flow-head-button min-w-0 max-w-full ${filter ? "font-semibold text-ink" : "text-soft"}`}>
        <span className="truncate">{selected}</span>
        <Icon name="down" className="size-3 flex-none text-muted" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 max-h-[60dvh] p-1">
        <button type="button" data-flow-filter-option="" aria-pressed={filter === ""} className="flow-filter-option text-xs" onClick={() => pick("")}>
          <span className="min-w-0 flex-1 truncate">{t("turns.filter.all")}</span>
          {filter === "" && <Icon name="check" className="size-3.5 flex-none text-ink" />}
        </button>
        {(jobsFilter || filter === "@jobs") && <button type="button" data-flow-filter-option="@jobs" aria-pressed={filter === "@jobs"} className="flow-filter-option text-xs" onClick={() => pick("@jobs")}>
          <span className="min-w-0 flex-1 truncate">{t("turns.filter.jobs")}</span>
          {filter === "@jobs" && <Icon name="check" className="size-3.5 flex-none text-ink" />}
        </button>}
        {choices.length > 0 && <div role="group" aria-label={t("turns.flow.participants")} className="mt-1 border-t border-rule pt-1">
          <div className="px-2.5 pt-0.5 pb-1 text-micro font-medium text-soft">{t("turns.flow.participants")}</div>
          {choices.map(column => {
            const { seat, label, since, last } = column, model = seatModel(seat), picked = filter === seat.key;
            return <button key={seat.key} type="button" data-flow-filter-option={seat.key} aria-pressed={picked}
              className="flow-filter-option flow-filter-participant text-xs" onClick={() => pick(picked ? "" : seat.key)}>
              <span className="flex w-full min-w-0 items-center gap-1.5">
                <span className="flex w-4 flex-none items-center justify-center font-semibold text-soft tabular-nums">{seatGlyph(column)}</span>
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5">
                  {seat.agent && <AgentMark name={seat.agent} model={seat.modelId ?? undefined} />}
                  <span className="font-semibold text-ink">{label}</span>
                  {model && <span className="min-w-0 wrap-anywhere font-normal text-soft">{model}</span>}
                </span>
                <span className="ml-auto flex flex-none items-center gap-1.5">
                  {since ? <WorkingTag since={since} /> : last && <time dateTime={last} className="text-soft">{clock(last)}</time>}
                  {picked && <Icon name="check" className="size-3.5 flex-none text-ink" />}
                </span>
              </span>
              {seat.aim && <span className="block w-full truncate pl-5.5 text-soft">{seat.aim}</span>}
              {marks.get(seat.key)?.length ? <span className="block w-full pl-5.5"><ConversationSummary events={marks.get(seat.key)} /></span> : null}
            </button>;
          })}
        </div>}
      </PopoverContent>
    </Popover>
    {filter && <button type="button" aria-label={t("turns.filter.clear")} onClick={() => choose("")}
      className="flow-head-button flow-head-icon flex-none text-soft">
      <Icon name="close" className="size-3.5" />
    </button>}
  </span>;
}
