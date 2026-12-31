import { Fragment, memo, useCallback, useMemo, useRef, useState, type CSSProperties } from "react";
import type { TurnSeat, TurnWork } from "@alpacawork/contract";
import { AgentMark } from "@/components/ui/agent-mark";
import { Words } from "@/components/ui/words";
import { Button, HEAD_MARK_GAP } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tag } from "@/components/ui/tag";
import { MENU_GROUP, menuRow } from "@/components/ui/menu-rows";
import { reducedMotion } from "@/lib/motion";
import { useWidthBucket } from "@/lib/element-width";
import { cn } from "@/lib/utils";
import { useNarrow } from "@/state/view-store";
import { flowProjection, flowSeatMatches, flowTouches, NO_FLOW_FILTER, type FlowFilter, type FlowProjection } from "@/domain/flow-participants";
import type { HistoryRow } from "@/domain/history-rows";
import { conversationBySeat, type ConversationMark, type WorkRow } from "@/domain/work-rows";
import { flowSizes, workingAmong } from "@/domain/turn-flow-layout";
import { keepPressedRow, noteExplicitScroll } from "../reading-position";
import { useRestoringReading } from "../reading-restoration";
import { lightRow } from "../scroll-report";
import { SeatNames, WorkDetailRow, type SeatName, type WorkReading } from "./TurnJob";
import { SeatGlyph, seatModel, useTurnWords, WorkingTag } from "./turn-words";
import { TurnFlowTrack, type FlowColumn, type GraphFocus } from "./TurnFlowGraph";
import { FlowLegendHelp } from "./FlowLegend";
import { ConversationSummary } from "./TurnConversation";

type Attention = { row: string } | { seat: string };
type ActiveSeat = { label: string; role: TurnSeat["role"] };
const filterKeyOf = (seatFilter: string | null, jobsOnly: boolean) => `${seatFilter ?? ""}\0${jobsOnly ? 1 : 0}`;
const orderKeyOf = (oldFirst: boolean, filterKey: string) => `${oldFirst ? 1 : 0}\0${filterKey}`;
/** Where a press of the timeline's heading stands. On a phone it is as tall as the participant chip beside it (32px,
 * a face of its own that note's 28px would leave short). */
const HEAD_PRESS = "flex-none narrow:min-h-8";
/** While a participant is picked, a compact card folds the sort to its mark: on a phone its reach leans to the free side,
 * as the mark alone is narrow there. */
const FOLDED_ORDER = "@max-[430px]:w-7 @max-[430px]:justify-center @max-[430px]:px-0 touch-target narrow:[--touch-inset-start:-0.125rem] narrow:[--touch-inset-end:-0.375rem]";
const touches = (row: WorkRow, seat: string) => row.seat === seat || row.to === seat;
const jobOf = (row: WorkRow) => row.kind === "note" ? row.note.of === "note" ? null : row.note.job : row.job;
const jobView = (row: WorkRow) => row.kind === "request" || row.kind === "report" || jobOf(row) !== null;

/** The work's events and execution intervals share a timeline, by the people who did the work. */
export const TurnFlow = memo(function TurnFlow({ work: told, records, projection: passedProjection, named, task, taskId, turnKey, onFollow, surface = "history",
  openRows, onRowOpenChange, oldFirst, onOldFirstChange, seatFilter, jobsOnly, onFilterChange, hasSeatList = false }: {
  work: TurnWork; records: readonly HistoryRow[]; projection?: FlowProjection; named: string | null; task: WorkReading["task"]; taskId: string; turnKey: string; onFollow: WorkReading["onFollow"];
  surface?: WorkReading["surface"]; openRows: ReadonlySet<string>; onRowOpenChange: (rowKey: string, open: boolean) => void;
  oldFirst: boolean; onOldFirstChange: (oldFirst: boolean) => void;
  seatFilter: string | null; jobsOnly: boolean; onFilterChange: (filter: FlowFilter) => void;
  /** True when the agent list sits directly above this timeline and carries the participant selection itself. */
  hasSeatList?: boolean;
}) {
  const { t, role, length } = useTurnWords();
  const narrow = useNarrow();
  const restoring = useRestoringReading(taskId);
  const filterKey = filterKeyOf(seatFilter, jobsOnly);
  const orderKey = orderKeyOf(oldFirst, filterKey);
  // Key ephemeral UI state to the active filter and order so changes from TurnAgents or TurnFlow reset identically.
  const [showAllFor, setShowAllFor] = useState<string | null>(null);
  const [attentionState, setAttentionState] = useState<{ key: string; value: Attention } | null>(null);
  const showAll = showAllFor === orderKey;
  const attention = attentionState?.key === filterKey ? attentionState.value : null;
  const setAttention = useCallback((next: Attention | null | ((current: Attention | null) => Attention | null)) => {
    setAttentionState(prev => {
      const current = prev?.key === filterKey ? prev.value : null;
      const resolved = typeof next === "function" ? next(current) : next;
      return resolved ? { key: filterKey, value: resolved } : null;
    });
  }, [filterKey]);
  const root = useRef<HTMLDivElement>(null);
  const projection = useMemo(() => passedProjection ?? flowProjection(told, records), [passedProjection, told, records]);
  const { source, work, rows: allRows } = projection;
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
    const owners = work.seats.filter(seat => seat.role === "owner" && here.has(seat.key));
    return work.seats.filter(seat => here.has(seat.key)).map((seat): FlowColumn => {
      const number = projection.memberNumbers.get(seat.key);
      const spans = work.working.filter(span => span.seat === seat.key);
      const label = number !== undefined ? t("turns.flow.member", { number })
        : seat.role === "owner" && owners.length > 1 ? `${role(seat)} ${owners.indexOf(seat) + 1}` : role(seat);
      return { seat, number, label,
        since: spans.find(span => span.to === null)?.from, last: spans.at(-1)?.to ?? undefined };
    });
  }, [allRows, work, t, projection]); // The role formatter and member labels change with the translation function.
  const names = useMemo(() => new Map(columns.map(column => [column.seat.key, { label: column.label, ordinal: column.number }])), [columns]);
  const seatName = useCallback((seat: TurnSeat): SeatName | null => names.get(seat.key) ?? null, [names]);

  const filtering = seatFilter !== null || jobsOnly;
  const rows = useMemo(() => allRows.filter(row => flowTouches(projection, seatFilter, row) && (!jobsOnly || jobView(row))), [allRows, projection, seatFilter, jobsOnly]);
  const spans = useMemo(() => filtering ? workingAmong(work.working, rows) : work.working, [filtering, rows, work.working]);
  const visibleColumns = useMemo(() => {
    if (!filtering) return columns;
    const here = new Set(rows.flatMap(row => [row.seat, row.to]).filter((key): key is string => key !== null));
    return columns.filter(({ seat }) => flowSeatMatches(projection, seatFilter, seat.key) || here.has(seat.key));
  }, [columns, filtering, projection, seatFilter, rows]);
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
  const seatMarks = visibleColumns.length > 1 || filtering;
  const orders = allRows.length > 3;
  const jobsFilter = allRows.some(row => row.kind === "request" || row.kind === "report") && allRows.some(row => !jobOf(row));
  const choices = allRows.length ? columns : [];
  const canFilter = jobsFilter || choices.length > 1 || seatFilter !== null || jobsOnly;
  const showJobsToggle = jobsFilter || jobsOnly;
  const activeSeat = useMemo<ActiveSeat | null>(() => {
    if (seatFilter === null) return null;
    const column = columns.find(each => each.seat.key === seatFilter);
    if (column) return { label: column.label, role: column.seat.role };
    const raw = source.seats.find(seat => seat.key === seatFilter);
    if (raw) {
      const label = raw.agents > 1 ? `${role(raw)}${t("turns.people", { count: raw.agents })}` : role(raw);
      return { label, role: raw.role };
    }
    const matched = columns.find(each => flowSeatMatches(projection, seatFilter, each.seat.key));
    return matched ? { label: matched.label, role: matched.seat.role }
      : { label: seatFilter, role: "member" };
  }, [seatFilter, columns, source.seats, role, t, projection]);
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
  const showHead = seatMarks || orders || (hasSeatList ? showJobsToggle : canFilter);

  /** Keep the controls under the pointer when the list below them changes. */
  const hold = () => {
    const el = root.current, area = el?.closest<HTMLElement>("[data-reader-content]"), head = el?.querySelector("[data-lane-head]");
    if (!el || !area || !head) return;
    const past = el.getBoundingClientRect().top - head.getBoundingClientRect().top;
    if (past < 0) { area.scrollTop += past; noteExplicitScroll(area); }
    keepPressedRow(el);
  };
  const choose = (next: FlowFilter) => { hold(); setAttentionState(null); setShowAllFor(null); onFilterChange(next); };
  const chooseSeat = (next: string | null) => choose({ seatFilter: next, jobsOnly });
  const clearSeat = () => choose({ seatFilter: null, jobsOnly });
  const toggleJobs = () => choose({ seatFilter, jobsOnly: !jobsOnly });
  const clearAll = () => choose(NO_FLOW_FILTER);
  const jump = useCallback((id: string, kind?: "report") => {
    const escaped = CSS.escape(id);
    const find = () => root.current?.querySelector<HTMLElement>(kind === "report" ? `[data-flow-row="report:${escaped}"]`
      : `[data-turn-job="${escaped}"], [data-turn-piece="${escaped}"]`);
    if (!find()) { onFilterChange(NO_FLOW_FILTER); setShowAllFor(orderKeyOf(oldFirst, filterKeyOf(null, false))); }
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
  }, [oldFirst, onFilterChange]);

  // Nothing went between anyone and nobody is at work: the list of who worked above it says all there is, so no empty
  // lanes and no word of their absence stand under it. Narrowed to nothing, it keeps its head, the way back to all.
  if (!projection.hasTimeline) return null;
  const order = orders && <Button variant="quiet" size="note" data-flow-order onClick={() => { hold(); setShowAllFor(null); onOldFirstChange(!oldFirst); }}
    aria-label={t(oldFirst ? "turns.order.toNew" : "turns.order.toOld")} title={t(oldFirst ? "turns.order.toNew" : "turns.order.toOld")}
    className={cn(HEAD_PRESS, hasSeatList && activeSeat && FOLDED_ORDER, oldFirst && "bg-tint font-semibold text-ink hover:bg-tint active:bg-tint-strong")}>
    <Words className={hasSeatList && activeSeat ? "@max-[430px]:hidden" : undefined}>{t(oldFirst ? "turns.order.old" : "turns.order.new")}</Words><Icon name="swap" className="size-3.5 flex-none rotate-90" />
  </Button>;
  const jobsToggle = showJobsToggle && <Button variant="quiet" size="note" data-flow-jobs-toggle aria-pressed={jobsOnly} onClick={toggleJobs}
    className={cn(HEAD_PRESS, "min-w-10 flex-initial aria-pressed:font-semibold")}>
    {jobsOnly && <Icon name="check" className="size-3 flex-none" />}
    <Words cut>{t("turns.filter.jobs")}</Words>
  </Button>;
  const pill = activeSeat && <ActiveSeatPill seat={activeSeat} shown={rows.length} total={allRows.length} onClear={clearSeat} />;
  return <div ref={root} data-turn-flow className="turn-lines @container px-card pl-(--hang) pb-3 [--hang:--spacing(4)] narrow:[--hang:--spacing(3)]" style={{
    "--lane-pitch": `${pitch}px`, "--lane-inset": `${size.inset}px`, "--turn-track": `${width}px`, "--flow-bar": `${size.bar}px`,
  } as CSSProperties} onPointerLeave={() => setAttention(null)}>
    {showHead
      ? <div data-lane-head data-flow-head-seats={hasSeatList || undefined} data-seat-active={hasSeatList && activeSeat ? "" : undefined}
        className="lane-head flow-head hang-start -mr-(--card-inset) pr-(--card-inset) border-y border-line text-xs">
        {seatMarks && <span className={cn("flex flex-none items-center self-start", HEAD_MARK_GAP)}>
          <LaneMarks columns={visibleColumns} narrow={narrow} focus={focus} setAttention={setAttention}
            interactive={hasSeatList && !narrow} selected={seatFilter} projection={projection} onChoose={chooseSeat} />
          <FlowLegendHelp columns={visibleColumns} oldFirst={oldFirst} />
        </span>}
        {hasSeatList
          // The last press's own padding stands past the line, so its words end on it; clipped at the head's edge.
          ? (activeSeat || orders || showJobsToggle) && <span data-flow-controls
              className="-me-(--card-inset) flex min-w-0 flex-1 items-center justify-end-safe gap-1 overflow-x-clip pe-[calc(var(--card-inset)-(--spacing(2)))]">
              {pill}{jobsToggle}{order}
            </span>
          : <span className="col-start-2 -mr-2 flex max-w-full min-w-0 items-center justify-self-end gap-x-1">
              {order}
              {canFilter && <FlowFilter seatFilter={seatFilter} jobsOnly={jobsOnly} jobsFilter={jobsFilter} choices={choices}
                marks={marks} seatLabel={activeSeat?.label ?? null} projection={projection} onChange={choose} />}
            </span>}
      </div> : <div aria-hidden className="hang-start -mr-(--card-inset) border-t border-line" />}
    {ordered.length || active > 0 ? <SeatNames.Provider value={seatName}>
      <TurnFlowTrack {...{ marks, size, width, pitch, focus, narrow, spans, requiredCount }} rows={ordered} columns={visibleColumns}
        all={mountAll} later={oldFirst ? 1 : -1} resetKey={`${oldFirst ? 1 : -1}:${seatFilter ?? ""}:${jobsOnly ? 1 : 0}`} nowLabel={active > 0 ? t("turns.flow.now") : null} seatMarks={seatMarks}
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
    </SeatNames.Provider> : filtering ? <div data-flow-empty className="flex flex-col items-start gap-2 py-3 text-xs text-soft">
      <p className="m-0">{t("turns.filter.empty")}</p>
      <Button variant="quiet" size="note" data-flow-clear onClick={clearAll}>{t("turns.filter.clear")}</Button>
    </div> : <p className="m-0 py-2 text-soft">{t("turns.nothing")}</p>}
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

const seatGlyph = ({ seat, number }: FlowColumn) => <SeatGlyph role={seat.role} number={number} />;

/** Column legend aligned over the timeline lanes; desktop hover highlights the lane and, under the agent list, clicking picks or clears it. */
function LaneMarks({ columns, narrow, focus, setAttention, interactive, selected, projection, onChoose }: {
  columns: readonly FlowColumn[]; narrow: boolean; focus: GraphFocus | null;
  setAttention: (target: Attention | null) => void;
  interactive: boolean; selected: string | null; projection: FlowProjection; onChoose: (next: string | null) => void;
}) {
  const { t, clock } = useTurnWords();
  const withAgentMarks = !narrow && columns.length <= 8;
  return <span className="flow-seats **:data-icon:size-3" aria-hidden={narrow || undefined}>
    {columns.map((column, index) => {
      const { seat, label, since, last } = column, model = seatModel(seat);
      const at = { left: `calc(var(--lane-inset) + var(--lane-pitch) * ${index})` };
      const description = !narrow ? [label, model, seat.aim, since ? `${t("turns.head.working")} · ${clock(since)}` : last ? clock(last) : null].filter(Boolean).join(" · ") : undefined;
      const picked = interactive && selected === seat.key;
      const matched = interactive && flowSeatMatches(projection, selected, seat.key);
      const inner = <>
        {withAgentMarks && seat.agent && <span className="flow-seat-agent"><AgentMark name={seat.agent} model={seat.modelId ?? undefined} className="size-2.5" /></span>}
        <span className={focus && !focus.seats.has(seat.key) && seat.role !== "owner" ? "flow-dim" : undefined}>{seatGlyph(column)}{since && <i className="flow-head-bar" />}</span>
      </>;
      if (!interactive) return <span key={seat.key} className="flow-seat text-micro" style={at} data-lane-mark-of={seat.key} data-live={!!since || undefined}
        title={description}
        onPointerEnter={narrow ? undefined : event => { if (event.pointerType !== "touch") setAttention({ seat: seat.key }); }}
        onPointerLeave={narrow ? undefined : () => setAttention(null)}>
        {inner}
      </span>;
      return <button key={seat.key} type="button" className="flow-seat row-lit row-apart absolute text-micro active:[--row-ground:var(--press)] aria-pressed:[--row-ground:var(--tint)] data-lane-matched:[--row-ground:var(--tint)]" style={at} data-lane-mark-of={seat.key} data-live={!!since || undefined}
        data-lane-matched={matched || undefined} aria-pressed={picked} aria-label={t(picked ? "turns.filter.clearParticipant" : "turns.filter.byParticipant", { name: label })} title={description}
        onClick={() => onChoose(picked ? null : seat.key)}
        onPointerEnter={event => { if (event.pointerType !== "touch") setAttention({ seat: seat.key }); }}
        onPointerLeave={() => setAttention(null)}>
        {inner}
      </button>;
    })}
  </span>;
}

function ActiveSeatPill({ seat, shown, total, onClear }: { seat: ActiveSeat; shown: number; total: number; onClear: () => void }) {
  const { t } = useTurnWords();
  const clearLabel = t("turns.filter.clearParticipant", { name: seat.label });
  // It gives way first. On a narrow card the mark and the count go before the name can collapse; the least width stays
  // under short real names, so their padding stays even, and keeps a long one legible with the × inside.
  return <button type="button" data-flow-seat-pill aria-label={clearLabel} title={clearLabel} onClick={onClear}
    className="group/pill focus-inset touch-target-y flex max-w-[min(--spacing(48),100%)] min-w-28 flex-[0_10000_auto] rounded-full @max-[540px]:min-w-16 narrow:@max-[540px]:min-w-15">
    <Tag className="h-7 w-full min-w-0 border-0 bg-tint px-2 font-semibold text-ink transition-[background-color] duration-(--motion-base) ease-out group-hover/pill:bg-[color-mix(in_oklab,var(--tint),var(--hover))] narrow:h-8 narrow:gap-0.5">
      <span aria-hidden className="inline-flex flex-none items-center justify-center text-soft @max-[540px]:hidden"><SeatGlyph role={seat.role} /></span>
      <span className="min-w-0 truncate">{seat.label}</span>
      <span className="flex-none text-micro font-medium text-soft tabular-nums @max-[540px]:hidden">{t("turns.filter.count", { shown, total })}</span>
      <Icon name="close" className="size-3 flex-none text-soft" />
    </Tag>
  </button>;
}

/** Single filter menu for the working card and for a timeline without an agent list: everything, requests & results, or any participant. */
function FlowFilter({ seatFilter, jobsOnly, jobsFilter, choices, marks, seatLabel, projection, onChange }: {
  seatFilter: string | null; jobsOnly: boolean; jobsFilter: boolean;
  choices: readonly FlowColumn[];
  marks: ReadonlyMap<string, ConversationMark[]>; seatLabel: string | null; projection: FlowProjection;
  onChange: (filter: FlowFilter) => void;
}) {
  const { t, clock } = useTurnWords();
  const [opened, setOpened] = useState(false);
  const active = seatFilter !== null || jobsOnly;
  const parts = [seatLabel, jobsOnly ? t("turns.filter.jobs") : null].filter(Boolean);
  const selected = parts.length ? parts.join(" · ") : t("turns.filter.all");
  const pick = (next: FlowFilter) => { onChange(next); setOpened(false); };
  return <span className={cn("inline-flex min-w-0 max-w-full items-center narrow:[--touch-room-x:--spacing(1)]", HEAD_MARK_GAP)}>
    <Popover open={opened} onOpenChange={setOpened}>
      <PopoverTrigger asChild>
        <Button variant="quiet" size="note" data-flow-filter aria-label={t("turns.filter.label")}
          className={cn(HEAD_PRESS, "min-w-0 max-w-full flex-initial data-[state=open]:bg-hover data-[state=open]:text-ink", active && "font-semibold text-ink")}>
          <Words cut>{selected}</Words>
          <Icon name="down" className="size-3 flex-none text-muted" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" pad="menu" className="w-80 max-h-[60dvh]">
        <button type="button" data-flow-filter-option="" aria-pressed={!active} className={menuRow(!active)} onClick={() => pick(NO_FLOW_FILTER)}>
          <span className="min-w-0 flex-1 truncate">{t("turns.filter.all")}</span>
          {!active && <Icon name="check" className="size-3.5 flex-none text-ink" />}
        </button>
        {(jobsFilter || jobsOnly) && <button type="button" data-flow-filter-option="@jobs" aria-pressed={jobsOnly} className={menuRow(jobsOnly)}
          onClick={() => pick({ seatFilter, jobsOnly: !jobsOnly })}>
          <span className="min-w-0 flex-1 truncate">{t("turns.filter.jobs")}</span>
          {jobsOnly && <Icon name="check" className="size-3.5 flex-none text-ink" />}
        </button>}
        {choices.length > 0 && <div role="group" aria-label={t("turns.flow.participants")} className="mt-1 border-t border-line pt-1">
          <div className={MENU_GROUP}>{t("turns.flow.participants")}</div>
          {choices.map(column => {
            const { seat, label, since, last } = column, model = seatModel(seat), picked = flowSeatMatches(projection, seatFilter, seat.key);
            return <button key={seat.key} type="button" data-flow-filter-option={seat.key} aria-pressed={picked}
              className={cn(menuRow(picked), "grid grid-cols-[1rem_minmax(0,1fr)] gap-x-1.5 gap-y-0.5")} onClick={() => pick({ seatFilter: picked ? null : seat.key, jobsOnly })}>
                <span className="flex items-center justify-center font-semibold text-soft tabular-nums">{seatGlyph(column)}</span>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5">
                    {seat.agent && <AgentMark name={seat.agent} model={seat.modelId ?? undefined} />}
                    <span className="font-semibold text-ink">{label}</span>
                    {model && <span className="min-w-0 wrap-anywhere text-xs font-normal text-soft">{model}</span>}
                  </span>
                  <span className="ml-auto flex flex-none items-center gap-1.5 text-xs">
                    {since ? <WorkingTag since={since} /> : last && <time dateTime={last} className="text-soft">{clock(last)}</time>}
                    {picked && <Icon name="check" className="size-3.5 flex-none text-ink" />}
                  </span>
                </span>
              {seat.aim && <span className="col-start-2 block truncate text-xs text-soft">{seat.aim}</span>}
              {marks.get(seat.key)?.length ? <span className="col-start-2 block text-xs"><ConversationSummary events={marks.get(seat.key)!} /></span> : null}
            </button>;
          })}
        </div>}
      </PopoverContent>
    </Popover>
    {active && <Button variant="quiet" size="icon" aria-label={t("turns.filter.clear")} onClick={() => pick(NO_FLOW_FILTER)}>
      <Icon name="close" className="size-3.5" />
    </Button>}
  </span>;
}
