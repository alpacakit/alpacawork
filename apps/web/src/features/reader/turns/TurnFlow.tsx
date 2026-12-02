import { memo, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { TurnJob, TurnSeat, TurnVerdict, TurnWork } from "@alpacawork/contract";
import { runPhaseKey } from "@alpacawork/contract";
import { Icon, type IconName } from "@/components/ui/icon";
import { reducedMotion } from "@/lib/motion";
import { useNarrow } from "@/state/view-store";
import { isAsker, listedSeats, notUsed, seatsOfWork, verdictOf, workingOver, workItems, type WorkItem } from "@/domain/history-turns";
import type { HistoryRow } from "@/domain/history-rows";
import type { MarkdownTask } from "../MarkdownBody";
import { keepPressedRow } from "../reading-position";
import { lightRow } from "../scroll-report";
import { JobRow, NoteRow, RecordRow, type JobPlace } from "./TurnJob";
import { Narrowing } from "./Narrowing";
import { endsOf, SeatMark, seatModel, seatTint, shortModel, useTurnWords, verdictIcon, verdictTone } from "./turn-words";

/** One line of the head: a seat, or whoever asked (a turn has one side that asks). */
type Column = { key: string; seats: string[]; role: TurnSeat["role"]; label: string };
/** Where a row's lines meet its words: the middle of its first line, and of its last, request's. */
const TOP = 20, LOW = 42;

function columnsOf(seats: readonly TurnSeat[], owner: string, from: string): Column[] {
  const askers = seats.filter(isAsker), rest = seats.filter(seat => !isAsker(seat));
  const label = (seat: TurnSeat) => seat.role === "owner" && rest.filter(each => each.role === "owner").length === 1 ? owner
    : seat.role === "child" ? seat.task ?? "" : shortModel(seat.modelId ?? seat.agent ?? "");
  const columns = rest.map(seat => ({ seat, label: label(seat) }));
  const named = columns.map(({ seat, label }) => {
    const same = columns.filter(each => each.seat !== seat && each.label === label);
    // The same model at two places: the effort tells them apart.
    const told = !same.length ? label : same.some(each => each.seat.role === seat.role) ? seat.effort ?? label : label;
    return { key: seat.key, seats: [seat.key], role: seat.role, label: told };
  });
  return askers.length ? [{ key: "from", seats: askers.map(seat => seat.key), role: (askers.find(seat => seat.role === "coordinator") ?? askers[0]!).role, label: from }, ...named] : named;
}
/** The line width a column takes, by how many stand beside each other: on a phone, in the reader's column, and in a wide one. */
const columnSizes = (count: number) => ({ narrow: count <= 2 ? 42 : Math.max(22, Math.min(30, 92 / count)), column: count <= 3 ? 46 : count > 5 ? 24 : Math.max(26, Math.min(36, 120 / count)), wide: Math.max(40, Math.min(56, 300 / count)) });
const mid = (column: number) => `calc(var(--col) * ${column + 0.5})`;

type FlowFilter = string | null;
/**
 * A turn's work on its agents' lines: each piece of work is one bar from when it was asked to when it came back, an arrow
 * for each, and the mark of whoever took it on their own line. `only`: one seat's work (its row opened); otherwise
 * everyone's, narrowed by the choice in the head. Too many lines for a phone, each piece keeps its own bar and the words
 * say who.
 */
export const TurnFlow = memo(function TurnFlow({ work: told, records, named, only, jobs, close, task, taskId, turnKey, onFollow }: { work: TurnWork; records: readonly HistoryRow[]; named: string | null; only: string | null; /** One person's, whatever seats they were on. */ jobs?: ReadonlySet<string>; close?: (from: HTMLElement) => void; task: MarkdownTask; taskId: string; turnKey: string; onFollow: (id: string) => void }) {
  const { t, role } = useTurnWords();
  const narrow = useNarrow();
  const [oldFirst, setOldFirst] = useState(false), [filter, setFilter] = useState<FlowFilter>(null);
  const root = useRef<HTMLDivElement>(null);
  const work = useMemo(() => seatsOfWork(told, records), [told, records]);
  const items = useMemo(() => {
    const endings = new Set(work.jobs.flatMap(job => job.ending ? [runPhaseKey(job.ending.run, "finished")] : []));
    return workItems(work, records.filter(({ report }) =>
      report.kind !== "run_end" || report.author?.kind !== "member" || !endings.has(report.key)));
  }, [work, records]);
  /** Questions whose answers here say how they took a result: the work they judged does not say it again. */
  const bySeat = useMemo(() => new Map(work.seats.map(seat => [seat.key, seat])), [work]);
  const itemKeys = useMemo(() => new Set(items.map(item => item.key)), [items]);
  /** The seats some item touches (`touches`): the ones the filter offers. */
  const touched = useMemo(() => new Set(items.flatMap(item => [item.seat, item.kind === "job" ? item.job.asker : item.kind === "record" ? item.to : null])), [items]);
  const pick = only ?? (filter === "@jobs" ? null : filter);
  const list = useMemo(() => items.filter(item => filter !== "@jobs" || only || item.kind === "job").filter(item => jobs && item.kind === "job" ? jobs.has(item.job.id) : !pick || touches(item, pick)), [items, filter, pick, only, jobs]);
  /** The verdict each answer shown here gave: said on the answer's row, and not again on the work it judged. */
  const verdictAt = useMemo(() => {
    const all = work.jobs.flatMap(job => job.verdicts);
    return new Map(list.flatMap(item => {
      const answer = item.kind === "record" ? item.row.report : null, verdict = answer?.answers && all.find(each => each.question?.id === answer.answers && each.at === answer.at);
      return verdict ? [[item.key, verdict] as const] : [];
    }));
  }, [list, work]);
  const toldHere = useMemo(() => new Set(verdictAt.values()), [verdictAt]);
  const rows = useMemo(() => oldFirst ? list : [...list].reverse(), [list, oldFirst]);
  const columns = useMemo(() => {
    const here = new Set(list.flatMap(item => [item.seat, ...item.kind === "job" ? [item.job.asker] : item.kind === "record" ? [item.to] : []]));
    const order = listedSeats(work).map(seat => seat.key), at = (seat: TurnSeat) => order.indexOf(seat.key);
    return columnsOf(work.seats.filter(seat => here.has(seat.key)).sort((a, b) => Number(isAsker(b)) - Number(isAsker(a)) || at(a) - at(b)), t("reportFeed.row.party.self"), t("turns.askedFrom"));
  }, [list, work, t]);
  const reading = useMemo(() => ({ task, taskId, turnKey, onFollow }), [task, taskId, turnKey, onFollow]);
  const rails = narrow && columns.length > 3;
  const column = (seat: string | null | undefined) => seat ? columns.findIndex(each => each.seats.includes(seat)) : -1;
  // How many seats each role's name stands for, counted once a render: a name shared by several gets its model.
  const sharing = new Map<string, number>();
  for (const seat of work.seats) { const name = role(seat); sharing.set(name, (sharing.get(name) ?? 0) + 1); }
  const many = (seat: TurnSeat) => (sharing.get(role(seat)) ?? 0) > 1;
  /** As its column is headed: a child by its id alone, so a phone's line holds the sentence. Each row asks for several names. */
  const names = new Map<TurnSeat, string>();
  const nameOf = (seat: TurnSeat) => {
    let name = names.get(seat);
    if (name === undefined) names.set(seat, name = (seat.role === "child" && seat.task
      || (seat.role === "parent" && seat.task ? t("turns.parentOf", { task: seat.task }) : seat.role === "user" ? t("turns.you") : role(seat))) + (many(seat) && seat.modelId ? ` ${shortModel(seat.modelId)}` : ""));
    return name;
  };
  /** Which way a row goes between two seats, told from the responsible's side. */
  const ends = (from: string | null | undefined, to: string | null | undefined) => endsOf(from ? bySeat.get(from) : undefined, to ? bySeat.get(to) : undefined, nameOf);
  const naming = (key: string | null | undefined) => { const seat = key ? bySeat.get(key) : undefined; return seat ? nameOf(seat) : null; };
  /** The head stays where it is while the list under it changes: what was scrolled past is let go, never the place of the hand. */
  const hold = () => {
    const el = root.current, area = el?.closest<HTMLElement>("[data-reader-content]"), head = el?.querySelector("[data-lane-head]");
    if (!el || !area || !head) return;
    const past = el.getBoundingClientRect().top - head.getBoundingClientRect().top;
    if (past < 0) area.scrollTop += past;
    keepPressedRow(el);
  };
  const choose = (next: FlowFilter) => { hold(); setFilter(next); };
  const jump = (id: string) => {
    const find = () => root.current?.querySelector<HTMLElement>(`[data-turn-job="${CSS.escape(id)}"]`);
    if (!find()) setFilter(null);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const row = find(), area = row?.closest("[data-reader-content]")?.getBoundingClientRect();
      if (!row || !area) return;
      const at = row.getBoundingClientRect();
      if (at.top < area.top + 80 || at.top > area.bottom - 160) row.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
      lightRow(row);
    }));
  };
  // Rows of one seat in a row stand under its name once.
  const groups: { seat: TurnSeat | undefined; rows: WorkItem[] }[] = [];
  for (const item of rows) {
    const last = groups.at(-1), seat = item.seat ? bySeat.get(item.seat) : undefined;
    if (last && last.seat === seat) last.rows.push(item); else groups.push({ seat, rows: [item] });
  }
  const later = new Map(list.map((item, at) => [item, list[at + 1]]));
  /** Each seat's line is drawn where it worked, and only there. */
  const working = (item: WorkItem) => workingOver(work.working, item.at, later.get(item)?.at);
  const lines = { columns, column, rails, oldFirst };
  const size = columnSizes(columns.length);
  return <div ref={root} data-turn-flow className="@container px-4 pb-3 narrow:px-3" style={{ "--col-narrow": `${size.narrow}px`, "--col-column": `${size.column}px`, "--col-wide": `${size.wide}px` } as CSSProperties}>
    <div className={`turn-lines ${rails ? "[--reach:1.5rem]" : "[--reach:calc(var(--lanes)+0.5rem)]"}`} style={{ "--lanes": `calc(var(--col) * ${columns.length})` } as CSSProperties}>
      <div data-lane-head className="lane-head -mx-4 flex items-end gap-2 border-y border-line bg-[color-mix(in_oklab,var(--hover)_70%,var(--lit))] px-4 pt-2 narrow:-mx-3 narrow:px-3 narrow:py-1">
        <button type="button" onClick={() => { hold(); setOldFirst(!oldFirst); }} aria-label={t(oldFirst ? "turns.order.toNew" : "turns.order.toOld")}
          className={`flex min-h-7 w-20 flex-none items-center gap-1 self-center rounded-sm text-left whitespace-nowrap text-soft hover:text-ink narrow:min-h-11 ${rails ? "" : "narrow:order-3 narrow:w-auto narrow:min-w-11 narrow:justify-center"}`}>
          <span>{t(oldFirst ? "turns.order.old" : "turns.order.new")}</span><Icon name="swap" className="size-3.5 rotate-90" /></button>
        {!rails && <Heads columns={columns} />}
        <span className="min-w-0 flex-1" />
        {close ? <button type="button" aria-label={t("turns.closeSeat")} onClick={event => close(event.currentTarget)} className="inline-flex size-7 flex-none items-center justify-center self-center rounded-sm text-soft hover:text-ink narrow:order-5 narrow:size-11"><Icon name="close" className="size-4" /></button>
          : <Narrowing aria-label={t("turns.filter.label")} value={filter ?? ""} onChange={event => choose(event.target.value || null)} clear={() => choose(null)} clearLabel={t("turns.filter.clear")} className="-mr-2 flex-initial self-center narrow:order-4">
            <option value="">{t("turns.filter.all")}</option><option value="@jobs">{t("turns.filter.jobs")}</option>
            {work.seats.filter(seat => seat.role !== "user" && touched.has(seat.key)).map(seat => <option key={seat.key} value={seat.key}>{`${role(seat)} ${seatModel(seat)}`.trim()}</option>)}</Narrowing>}
      </div>
      {groups.map((group, at) => <section key={group.rows.at(oldFirst ? 0 : -1)!.key} className={`relative flex gap-2 ${at ? "before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-rule" : ""}`}>
        <SeatName seat={group.seat} pressed={!only && filter === group.seat?.key} choose={only || !group.seat ? null : () => choose(filter === group.seat!.key ? null : group.seat!.key)} />
        <div className="flex min-w-0 flex-1 flex-col">
          {rails && group.seat && <span className="flex items-center gap-1.5 pt-2.5"><SeatMark role={group.seat.role} /><span className="font-semibold" style={{ color: seatTint(group.seat) }}>{role(group.seat)}</span>
            {!isAsker(group.seat) && <span className="text-soft">{shortModel(group.seat.modelId ?? "")}</span>}</span>}
          <ol className="m-0 flex min-w-0 flex-1 list-none flex-col p-0 [&>li:last-child]:flex-1">{group.rows.map(item => {
            const said = item.kind === "record" ? markOf(verdictAt.get(item.key), item.row.report.picks) : null;
            const track = rails ? <Rail item={item} said={said} oldFirst={oldFirst} /> : <Track item={item} said={said} working={working(item)} {...lines} />;
            if (item.kind === "note") return <NoteRow key={item.key} note={item.note} track={track} />;
            if (item.kind === "record") { const verdict = verdictAt.get(item.key), next = verdict?.next?.job;
              return <RecordRow key={item.key} row={item.row} ends={ends(item.seat, item.to)} verdict={verdict} jump={next && itemKeys.has(next) ? () => jump(next) : undefined} named={named === item.row.key} track={track} reading={reading} />; }
            const { job } = item, verdict = verdictOf(job), judge = verdict ? judgeSeat(job, verdict, work) : null, seat = bySeat.get(job.seat)!;
            const targets = job.verdicts.flatMap(({ next }) => next?.job && itemKeys.has(next.job) ? [next.job] : []);
            const place: JobPlace = { asker: naming(job.asker), told: toldHere, bare: rails, rails, oldFirst,
              ends: { request: ends(job.asker, job.seat), report: ends(job.seat, job.asker), verdict: each => ends(judgeSeat(job, each, work), job.seat) },
              jump: targets.length ? id => targets.includes(id) ? () => jump(id) : undefined : undefined };
            return <JobRow key={item.key} job={job} seat={seat} place={place} lines={`${rails} ${JSON.stringify([place.ends.request, place.ends.report, job.verdicts.map(place.ends.verdict)])} ${columns.map(each => each.key).join()} ${working(item).map(span => `${span.seat}${span.back}`).join()} ${JSON.stringify(targets)}`} track={track} reading={reading}
              judged={verdict && (rails ? <RailMark verdict={verdict} oldFirst={oldFirst} /> : column(judge) >= 0 ? <JudgeMark verdict={verdict} at={column(judge)} working={working(item)} {...lines} /> : <Track item={null} working={working(item)} {...lines} />)}
/>;
          })}</ol></div></section>)}
      {!groups.length && <p className="m-0 py-2 text-soft">{t("turns.nothing")}</p>}
    </div></div>;
});

const touches = (item: WorkItem, seat: string) => item.seat === seat || item.kind === "job" && item.job.asker === seat || item.kind === "record" && item.to === seat;
/** Whose line a judgment is drawn on: whoever asked, or the Coordinator that recorded the user's. */
const judgeSeat = (job: TurnJob, verdict: TurnVerdict, work: TurnWork) => verdict.by === "asker"
  ? work.seats.find(seat => seat.task === (verdict.actorTask ?? verdict.question?.askedTo) && seat.role !== "member")?.key ?? job.asker
  : verdict.by ? work.seats.find(seat => seat.role === verdict.by)?.key ?? null : null;

function Heads({ columns }: { columns: readonly Column[] }) {
  // Names stand on as many steps as it takes for neighbours not to meet.
  const steps = Math.min(columns.length, columns.length > 3 ? 2 : 1);
  return <span className="relative block w-(--lanes) flex-none" style={{ height: steps * 15 + 20 }}>{columns.map((each, at) => {
    const up = (columns.length - 1 - at) % steps;
    return <span key={each.key} className="absolute bottom-0 flex w-0 flex-col items-center" style={{ left: mid(at) }}><span className="absolute whitespace-nowrap text-xs leading-none text-ink" style={{ bottom: 21 + up * 15 }}>{each.label}</span>
      {up > 0 && <span className="absolute w-px bg-line" style={{ bottom: 18, height: up * 15 }} />}<span className="pb-0.5"><SeatMark role={each.role} /></span></span>;
  })}</span>;
}

function SeatName({ seat, pressed, choose }: { seat: TurnSeat | undefined; pressed: boolean; choose: (() => void) | null }) {
  const { t, role } = useTurnWords();
  if (!seat) return <span className="-ml-1 w-21 flex-none narrow:hidden" />;
  const name = role(seat);
  return <button type="button" disabled={!choose} aria-pressed={pressed} aria-label={choose ? t("turns.filter.only", { who: `${role(seat)} ${seatModel(seat)}`.trim() }) : undefined} onClick={choose ?? undefined}
    className="-ml-1 mt-1.5 flex w-21 flex-none flex-col self-start rounded-sm px-1 py-1 text-left enabled:hover:bg-hover enabled:hover:text-ink focus-visible:outline-2 focus-visible:outline-ink narrow:hidden">
    <span className="flex items-start gap-1" style={{ color: seatTint(seat) }}><span className="flex h-4.5 items-center"><SeatMark role={seat.role} /></span><span className="min-w-0 leading-tight">
      <span className={`block py-px font-semibold [word-break:auto-phrase] ${seat.role === "coordinator" ? "text-micro leading-tight" : ""}`}>{name}</span>
      {seat.modelId && seat.role !== "coordinator" && <span className="block truncate text-soft">{shortModel(seat.modelId)}</span>}</span></span></button>;
}

type Lines = { columns: readonly Column[]; column: (seat: string | null | undefined) => number; oldFirst: boolean; rails: boolean };
const Lane = ({ at, className = "bg-line opacity-60 w-px", style }: { at: number; className?: string; style?: CSSProperties }) => <span className={`absolute inset-y-0 -translate-x-1/2 ${className}`} style={{ left: mid(at), ...style }} />;
function Base({ columns, column, working, children }: Pick<Lines, "columns" | "column"> & { working: TurnWork["working"]; children?: ReactNode }) {
  return <span aria-hidden className="relative w-(--lanes) flex-none self-stretch">{columns.map((each, at) => <Lane key={each.key} at={at} />)}
    {working.map((span, at) => column(span.seat) >= 0 && <Lane key={`w${at}`} at={column(span.seat)} className="w-0.5" style={{ background: span.back ? "var(--sent-back)" : "var(--muted)", opacity: span.back ? 0.9 : 0.55 }} />)}{children}</span>;
}

/** A row's lines: its bar, and the arrows of what was asked and what came back. */
/** What an answer decided, to the eye: as its verdict, or in ink with a dot for the choices it named. */
type Said = { tone: string; icon: IconName } | null;
const markOf = (verdict: TurnVerdict | undefined, picks: unknown): Said => verdict ? { tone: verdictTone(verdict), icon: verdictIcon(verdict) } : picks ? { tone: "var(--ink)", icon: "dot" } : null;

function Track({ item, said, working, columns, column, oldFirst }: Lines & { item: WorkItem | null; said?: Said; working: TurnWork["working"] }) {
  if (!item) return <Base columns={columns} column={column} working={working} />;
  // An answer that decided something: its arrow in the decision's colour, and the decision's mark on the line of whoever made it.
  if (said && item.kind === "record") return <Base columns={columns} column={column} working={working}><Arrow from={column(item.seat)} to={column(item.to)} style={{ top: TOP }} strong tone={said.tone} />
    {column(item.seat) >= 0 && <Badge at={column(item.seat)} style={{ top: TOP }} color={said.tone}><Icon name={said.icon} className="size-3" /></Badge>}</Base>;
  if (item.kind !== "job") return <Base columns={columns} column={column} working={working}><Arrow from={column(item.seat)} to={item.kind === "record" ? column(item.to) : -1} style={{ top: TOP }} /></Base>;
  const { job } = item, verdict = verdictOf(job), failed = !!job.report?.failure, at = column(job.seat), asker = column(job.asker);
  const tone = failed ? "var(--error)" : verdict ? verdictTone(verdict) : "var(--muted)", strong = failed || notUsed(verdict);
  const reported: CSSProperties = oldFirst && job.request ? { bottom: LOW } : { top: TOP }, asked: CSSProperties = !job.report ? { top: TOP } : oldFirst ? { top: TOP } : { bottom: LOW };
  const judge = verdict ? verdict.by === "asker" ? asker : -1 : -1;
  return <Base columns={columns} column={column} working={working}>
    {job.request && job.report && <span className="absolute w-1 -translate-x-1/2" style={{ left: mid(at), top: TOP, bottom: LOW, background: tone, opacity: strong ? 1 : 0.6 }} />}
    {judge >= 0 && job.report && <span className="absolute w-0.5 -translate-x-1/2" style={{ left: mid(judge), background: tone, ...oldFirst ? job.request ? { bottom: 0, height: LOW } : { top: TOP, bottom: 0 } : { top: 0, height: TOP } }} />}
    {job.report && <Arrow from={at} to={asker} style={reported} strong />}
    {job.request && <Arrow from={asker} to={at} style={asked} tone={job.request.again ? "var(--sent-back)" : undefined} />}
    {failed && <Badge at={at} style={reported} color="var(--error)"><Icon name="error" className="size-3" /></Badge>}</Base>;
}
/** From one line to another, at a row's height: the head lands on the receiver's line. With nobody to land on, a ring on its own. */
function Arrow({ from, to, style, strong, tone }: { from: number; to: number; style: CSSProperties; strong?: boolean; tone?: string }) {
  if (from < 0) return null;
  const at = { ...style, left: mid(from) };
  if (to < 0 || to === from) return <span className="absolute size-2 -translate-1/2 rounded-full border-[1.5px] border-muted bg-lit" style={lift(at, 4)} />;
  const color = tone ?? "var(--muted)", width = strong ? 2.25 : tone ? 1.75 : 1.25, right = to > from, left = Math.min(from, to), dot = strong ? 7 : 5, head = strong ? 9 : 7;
  return <>
    <span className="absolute" style={{ ...lift(style, width / 2), left: `calc(var(--col) * ${left + 0.5} + ${right ? 0 : 6}px)`, width: `calc(var(--col) * ${Math.abs(to - from)} - 6px)`, height: width, background: color }} />
    <span className="absolute -translate-x-1/2 rounded-full" style={{ ...lift(style, dot / 2), left: mid(from), width: dot, height: dot, background: color }} />
    <span className="absolute" style={{ ...lift(style, head / 2), left: right ? `calc(var(--col) * ${to + 0.5} - 8px)` : `calc(var(--col) * ${to + 0.5} + 1px)`, width: 7, height: head, background: color, clipPath: right ? "polygon(0 0, 100% 50%, 0 100%)" : "polygon(100% 0, 0 50%, 100% 100%)" }} /></>;
}
const lift = (style: CSSProperties, by: number): CSSProperties => typeof style.top === "number" ? { ...style, top: style.top - by } : { ...style, bottom: (style.bottom as number) - by };
const Badge = ({ at, style, color, children }: { at: number; style: CSSProperties; color: string; children: ReactNode }) => <span className="absolute inline-flex size-4 -translate-x-1/2 items-center justify-center rounded-full text-lit" style={{ ...lift(style, 8), left: mid(at), background: color }}>{children}</span>;

const badgeTop = (verdict: TurnVerdict, oldFirst: boolean) => (oldFirst ? 10 : 16) + (notUsed(verdict) ? 4 : 0);
/** The lines beside how a report was taken: the mark on the line of whoever took it, joined to where the report arrived. */
function JudgeMark({ verdict, at, working, columns, column, oldFirst }: Lines & { verdict: TurnVerdict; at: number; working: TurnWork["working"] }) {
  const top = badgeTop(verdict, oldFirst), tone = verdictTone(verdict);
  return <Base columns={columns} column={column} working={working}><span className="absolute w-0.5 -translate-x-1/2" style={{ left: mid(at), background: tone, ...oldFirst ? { top: 0, height: top } : { top, bottom: 0 } }} />
    <Badge at={at} style={{ top }} color={tone}><Icon name={verdictIcon(verdict)} className="size-3" /></Badge></Base>;
}
/** Too many lines for a phone: a piece of work keeps its own bar and marks, and the words say who. */
function Rail({ item, said, oldFirst }: { item: WorkItem; said?: Said; oldFirst: boolean }) {
  const job = item.kind === "job" ? item.job : null, verdict = job ? verdictOf(job) : null, failed = !!job?.report?.failure;
  const tone = failed ? "var(--error)" : verdict ? verdictTone(verdict) : said ? said.tone : "var(--muted)", plain = !failed && !verdict;
  const bar = !!job?.request && !!job.report, report: CSSProperties = oldFirst && bar ? { bottom: LOW } : { top: TOP }, ask: CSSProperties = oldFirst ? { top: TOP } : { bottom: LOW };
  return <span aria-hidden className="relative w-4 flex-none self-stretch">
    {bar && <span className="absolute left-[7px] w-0.5" style={{ top: TOP, bottom: LOW, background: tone, opacity: plain ? 0.6 : 1 }} />}
    {bar && <span className="absolute left-[5px] size-1.5 rounded-full" style={{ ...lift(ask, 3), background: job.request!.again ? "var(--sent-back)" : "var(--muted)" }} />}
    {verdict && <span className="absolute left-[7px] w-0.5" style={{ background: tone, ...oldFirst ? bar ? { bottom: 0, height: LOW } : { top: TOP, bottom: 0 } : { top: 0, height: TOP } }} />}
    {failed ? <span className="absolute left-0 inline-flex size-4 items-center justify-center rounded-full text-lit" style={{ ...lift(report, 8), background: tone }}><Icon name="error" className="size-3" /></span>
      : <span className="absolute left-[4px] size-2 rounded-full" style={{ ...lift(report, 4), background: tone }} />}</span>;
}
function RailMark({ verdict, oldFirst }: { verdict: TurnVerdict; oldFirst: boolean }) {
  const top = badgeTop(verdict, oldFirst), tone = verdictTone(verdict);
  return <span aria-hidden className="relative w-4 flex-none self-stretch"><span className="absolute left-[7px] w-0.5" style={{ background: tone, ...oldFirst ? { top: 0, height: top } : { top, bottom: 0 } }} />
    <span className="absolute left-0 inline-flex size-4 items-center justify-center rounded-full text-lit" style={{ top: top - 8, background: tone }}><Icon name={verdictIcon(verdict)} className="size-3" /></span></span>;
}
