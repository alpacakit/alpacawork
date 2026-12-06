import { memo, useCallback, useMemo, useRef, useState, type CSSProperties } from "react";
import type { TurnSeat, TurnWork } from "@alpacawork/contract";
import { runPhaseKey } from "@alpacawork/contract";
import { Icon } from "@/components/ui/icon";
import { reducedMotion } from "@/lib/motion";
import { useNarrow } from "@/state/view-store";
import { isAsker, listedSeats, seatsOfWork, workItems, type WorkItem } from "@/domain/history-turns";
import type { HistoryRow } from "@/domain/history-rows";
import { workRows, workThreads } from "@/domain/work-rows";
import { MOST_LANES_NARROW, PITCH, threadLanes } from "../lanes";
import { keepPressedRow, noteExplicitScroll } from "../reading-position";
import { lightRow } from "../scroll-report";
import { Narrowing } from "./Narrowing";
import { SeatNames, WorkDetailRow, seatInk, type SeatName, type WorkReading } from "./TurnJob";
import { SeatMark, seatModel, shortModel, useTurnWords, verdictTone } from "./turn-words";

type Column = { seat: TurnSeat; label: string };
const roles = ["user", "coordinator", "parent", "owner", "member", "child"];
const touches = (item: WorkItem, seat: string) => item.seat === seat
  || item.kind === "job" && (item.job.asker === seat || item.job.requests.some(request => request.asker === seat))
  || item.kind === "record" && item.to === seat;

/** As many items as are read at a glance in either order: the order is offered only past them. */
const FEW = 3;

/** The work uses the same rows and hand-overs as History, on the lanes of the people who did it. */
export const TurnFlow = memo(function TurnFlow({ work: told, records, named, task, taskId, turnKey, onFollow, surface = "history", openRows, onRowOpenChange }: {
  work: TurnWork; records: readonly HistoryRow[]; named: string | null; task: WorkReading["task"]; taskId: string; turnKey: string; onFollow: WorkReading["onFollow"];
  surface?: WorkReading["surface"]; openRows?: ReadonlySet<string>; onRowOpenChange?: (rowKey: string, open: boolean) => void;
}) {
  const { t, role } = useTurnWords();
  const narrow = useNarrow();
  const [oldFirst, setOldFirst] = useState(false);
  const [filter, setFilter] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const work = useMemo(() => seatsOfWork(told, records), [told, records]);
  const items = useMemo(() => {
    const endings = new Set(work.jobs.flatMap(job => job.ending ? [runPhaseKey(job.ending.run, "finished")] : []));
    return workItems(work, records.filter(({ report }) =>
      report.kind !== "run_end" || report.author?.kind !== "member" || !endings.has(report.key)));
  }, [work, records]);
  const eligible = useMemo(() => new Set(items.flatMap(item => [item.seat, ...(item.kind === "job" ? [item.job.asker, ...item.job.requests.map(request => request.asker)]
    : item.kind === "record" ? [item.to] : [])])), [items]);
  const plain = (seat: TurnSeat) => seat.role === "child" ? seat.task ?? role(seat) : role(seat);
  // Where two seats of the work share a role, the head, the rows and the filter call each by one name, settled here for
  // the whole work: neither a filter nor the lanes a width leaves room for changes it.
  const names = useMemo(() => seatNames(work.seats.filter(seat => eligible.has(seat.key)), plain), [work.seats, eligible, t]);
  const seatName = useCallback((seat: TurnSeat) => names.get(seat.key) ?? null, [names]);
  const pick = filter === "@jobs" ? null : filter;
  const list = useMemo(() => items.filter(item => (filter !== "@jobs" || item.kind === "job") && (!pick || touches(item, pick))), [filter, items, pick]);
  const rows = useMemo(() => workRows(list, work), [list, work]);
  const bySeat = useMemo(() => new Map(work.seats.map(seat => [seat.key, seat])), [work.seats]);
  const columns = useMemo(() => {
    const here = new Set(rows.flatMap(row => [row.seat, row.to]));
    // You, the Coordinator and a parent have a lane where a row here comes from or goes to them, as outside. Where a phone
    // cannot fit every lane, those who did the work keep theirs, and a hand-over with an asker is told by its row's names.
    const all = [...new Set([...work.seats.filter(isAsker), ...listedSeats(work)])].filter(seat => here.has(seat.key))
      .sort((a, b) => roles.indexOf(a.role) - roles.indexOf(b.role));
    const doers = all.filter(seat => !isAsker(seat));
    return narrow && all.length > MOST_LANES_NARROW && doers.length <= MOST_LANES_NARROW ? doers : all;
  }, [narrow, rows, work]);
  const folded = narrow && columns.length > MOST_LANES_NARROW;
  const count = folded ? 1 : columns.length;
  const { tracks, unmet } = useMemo(() => {
    const at = new Map(columns.map((seat, index) => [seat.key, index]));
    const { acts, bands } = workThreads(rows, key => key ? at.get(key) ?? -1 : -1);
    // A row's dot and arrow are its sender's colour, and a lane's line its seat's (threadLanes). Work asked for again
    // after a send-back runs in the sent-back colour, from the request to what came of it.
    const lanes = acts.map((act, index) => {
      const row = rows[index]!, again = row.kind === "request" && row.request.again;
      return { ...act, ink: again ? "redo" as const : seatInk(bySeat.get(row.seat ?? "")), ...again && { line: "redo" as const } };
    });
    // Where the lines cannot show who received a hand-over, its row names them: the sender or the receiver has no lane
    // here, or no later row here took it up, so its line ends on an empty stretch of the receiver's lane.
    const unmet = acts.map((act, index) => {
      const { seat, to } = rows[index]!;
      return !!to && to !== seat && (act.lane === null || act.to === undefined || act.taken === undefined);
    });
    // A shared mark column does not connect different people, or stack their verdict bands: its line is nobody's.
    if (folded) return { unmet, tracks: threadLanes(lanes.map(({ lane, ink, line }) => ({ lane: lane === null ? null : 0, ink, line })), () => "task" as const) };
    return { unmet, tracks: threadLanes(lanes, lane => seatInk(columns[lane]),
      bands.map(band => ({ ...band, tone: band.verdict ? verdictTone(band.verdict) : "var(--error)" }))) };
  }, [bySeat, columns, folded, rows]);
  const ordered = useMemo(() => rows.map((row, index) => ({ row, track: tracks[index]!, unmet: unmet[index]! })), [rows, tracks, unmet]);
  const reading = useMemo(() => ({ task, taskId, turnKey, onFollow, surface }), [task, taskId, turnKey, onFollow, surface]);
  const jumpKeys = useMemo(() => new Set(work.jobs.map(job => job.id)), [work.jobs]);

  /** Keep the controls under the pointer when the list below them changes. */
  const hold = () => {
    const el = root.current, area = el?.closest<HTMLElement>("[data-reader-content]"), head = el?.querySelector("[data-lane-head]");
    if (!el || !area || !head) return;
    const past = el.getBoundingClientRect().top - head.getBoundingClientRect().top;
    if (past < 0) { area.scrollTop += past; noteExplicitScroll(area); }
    keepPressedRow(el);
  };
  const choose = (next: string) => { hold(); setFilter(next); };
  const jump = useCallback((id: string) => {
    const escaped = CSS.escape(id);
    const find = () => root.current?.querySelector<HTMLElement>(`[data-turn-job="${escaped}"]`)
      ?? root.current?.querySelector<HTMLElement>(`[data-turn-piece="${escaped}"]`);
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

  const heads = columns.map(seat => ({ seat, label: names.get(seat.key)?.label ?? plain(seat) }));
  // What the band over the work offers is only what changes it. A choice that leaves every row, or none, is not offered;
  // with nothing left to choose there is no filter, and a few rows are read at a glance in either order. Who each lane is
  // the list of seats over it and each row's own names say: the band marks the lanes only where there are two or more.
  // Requests and results are offered only where one is left to show: a job that only used tokens is neither.
  const choices = useMemo(() => {
    const changes = (keep: (item: WorkItem) => boolean) => { const kept = items.filter(keep).length; return kept > 0 && kept < items.length; };
    const says = items.some(item => item.kind === "job" && (item.job.request !== null || item.job.report !== null));
    return { jobs: says && changes(item => item.kind === "job"), seats: work.seats.filter(seat => seat.role !== "user" && eligible.has(seat.key) && changes(item => touches(item, seat.key))) };
  }, [items, work.seats, eligible]);
  const filters = filter !== "" || choices.jobs || choices.seats.length > 0;
  const orders = items.length > FEW;
  const marks = count > 1 && !folded;
  return <div ref={root} data-turn-flow className="turn-lines @container px-4 pb-3 narrow:px-3" style={{
    "--lane-pitch": `${narrow ? PITCH.narrow : PITCH.wide}px`,
    "--lane-count": count,
  } as CSSProperties}>
    {marks || orders || filters ? <div data-lane-head className="lane-head -mx-4 flex min-h-9 flex-wrap items-center gap-x-2 border-y border-line bg-(--lane-ground) px-4 text-xs narrow:-mx-3 narrow:min-h-11 narrow:px-3">
      {marks && <Heads columns={heads} />}
      {/* The controls stay together, at the band's end. */}
      <span data-lane-controls className="ml-auto flex max-w-full flex-none items-center gap-x-2">
      {orders && <button type="button" onClick={() => { hold(); setOldFirst(!oldFirst); }} aria-label={t(oldFirst ? "turns.order.toNew" : "turns.order.toOld")}
        className="flex min-h-8 flex-none items-center gap-1 rounded-sm whitespace-nowrap text-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-ink narrow:min-h-11">
        {t(oldFirst ? "turns.order.old" : "turns.order.new")}<Icon name="swap" className="size-3.5 rotate-90" />
      </button>}
      {/* The last control's ground stands out past the band's edge, and its mark sits at the ground's right, under the ∨ above it. */}
      {filters && <Narrowing className="-mr-2" aria-label={t("turns.filter.label")} value={filter} onChange={event => choose(event.target.value)} clear={() => choose("")} clearLabel={t("turns.filter.clear")}>
          <option value="">{t("turns.filter.all")}</option>{(choices.jobs || filter === "@jobs") && <option value="@jobs">{t("turns.filter.jobs")}</option>}
          {work.seats.filter(seat => choices.seats.includes(seat) || seat.key === filter).map(seat => <option key={seat.key} value={seat.key}>{names.get(seat.key)?.label ?? `${role(seat)} ${seatModel(seat)}`.trim()}</option>)}
        </Narrowing>}
      </span>
    </div> : <div aria-hidden className="-mx-4 border-t border-line narrow:-mx-3" />}
    {ordered.length ? <SeatNames.Provider value={seatName}><ol className="m-0 list-none p-0">
      {(oldFirst ? ordered : [...ordered].reverse()).map(({ row, track, unmet }) => {
        const next = (row.kind === "verdict" || row.kind === "record") ? row.verdict?.next?.job : null;
        return <WorkDetailRow key={row.key} row={row} track={track} count={count} flow={oldFirst ? "down" : "up"}
          sender={bySeat.get(row.seat ?? "")} receiver={bySeat.get(row.to ?? "")} home={row.kind === "report" ? bySeat.get(row.job.seat)?.task ?? taskId : taskId}
          named={row.kind === "record" && named === row.row.key} namedSeats={folded || unmet} reading={reading}
          open={openRows ? openRows.has(row.key) : undefined} onOpenChange={onRowOpenChange}
          jump={next && jumpKeys.has(next) ? jump : undefined} />;
      })}
    </ol></SeatNames.Provider> : <p className="m-0 py-2 text-soft">{t("turns.nothing")}</p>}
  </div>;
});

/**
 * The names of seats that share a role: the role with the model's family (shortModel), then its effort where the
 * family is shared, then their place among them in lane order where that is shared too. A name says what tells the
 * seat apart in words a tap can read, with no pointer to rest on it. A seat its role alone tells apart is not in the map.
 */
function seatNames(seats: readonly TurnSeat[], plain: (seat: TurnSeat) => string): ReadonlyMap<string, SeatName> {
  const ordered = [...seats].sort((a, b) => roles.indexOf(a.role) - roles.indexOf(b.role));
  const shared = (labels: readonly string[], label: string) => labels.indexOf(label) !== labels.lastIndexOf(label);
  const first = ordered.map(plain);
  const families = ordered.map((seat, index) => seat.modelId && shared(first, first[index]!) ? shortModel(seat.modelId) : undefined);
  const models = first.map((label, index) => families[index] ? `${label} ${families[index]}` : label);
  const efforts = models.map((label, index) => {
    const effort = ordered[index]!.effort;
    return effort && shared(models, label) ? `${label}(${effort})` : label;
  });
  return new Map(ordered.flatMap((seat, index) => {
    const label = efforts[index]!;
    const ordinal = shared(efforts, label) ? efforts.slice(0, index + 1).filter(other => other === label).length : undefined;
    const full = ordinal ? `${label} ${ordinal}` : label;
    return full === first[index] ? [] : [[seat.key, { label: full, family: families[index], ordinal }]];
  }));
}

function Heads({ columns }: { columns: readonly Column[] }) {
  return <span className="relative h-5 w-(--turn-track) flex-none">{columns.map(({ seat, label }, index) =>
    <span key={seat.key} className="absolute inset-y-0 flex -translate-x-1/2 items-center" data-lane-mark-of={seat.key} role="img"
      aria-label={label} title={label} style={{ left: `calc(var(--lane-inset) + var(--lane-pitch) * ${index})` }}>
      <SeatMark role={seat.role} />
    </span>)}</span>;
}
