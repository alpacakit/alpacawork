import type { AnalysisCostTag, AnalysisQualityTag } from "@alpacawork/contract/analysis-compare";
import { useId, useRef, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureChevron, OpeningBody, PRESS, useOpening } from "@/components/ui/disclosure";
import { Tag } from "@/components/ui/tag";
import { TextMark } from "@/components/ui/text-mark";
import { useWidthBucket } from "@/lib/element-width";
import { cn } from "@/lib/utils";
import { decimalText, format, share } from "./format";
import { KeptIn, useKept } from "./kept";
import { ModelName, OpenMark, LINED_ROW, TIP_NEAREST, tipOpens } from "./parts";
import { TaskLink } from "./DetailRows";
import type { CompareView, CompareWork } from "./contract";
import { BlockTitle } from "./OverviewParts";

/** Under this many a share or a median is shown but never judged (the server marks it `few`). */
export const FEW = 10;
export const usd = (value: number | null) => value === null ? "—" : format("money", value);
/** An amount of money over the tokens it was for: the money is what is compared, so the tokens stand back under it. */
export function Spent({ cost, tokens }: { cost: number | null; tokens: number | null }) {
  const { t } = useTranslation("analysis");
  return !tokens ? <>{usd(cost || null)}</> : <>{usd(cost)}
    <small className="block text-xs font-normal opacity-70"><span className="sr-only">{t("overview.metric.tokens")} </span>{format("tokens", tokens)}</small></>;
}

/** A model as the comparison keys it (`claude-opus-5-6(high)`), written as the analysis names every model. */
export function ModelKey({ name }: { name: string }) {
  const match = /^(.*)\(([^()]+)\)$/.exec(name);
  return <span className="[text-wrap:wrap]"><ModelName model={{ name: match?.[1] ?? name, effort: match?.[2] ?? null }} /></span>;
}

export function QualityTag({ value, prefix }: { value: AnalysisQualityTag | null; prefix?: boolean }) {
  const { t } = useTranslation("analysis");
  if (!value) return null;
  return <Tag tone={value === "better" ? "ok-tint" : value === "worse" ? "ng-tint" : "neutral-tint"}>
    {prefix && t("compare.quality")} {t(value === "unclear" ? "compare.unclear" : `compare.qualityTag.${value}`)}</Tag>;
}
export function CostTag({ value, prefix }: { value: AnalysisCostTag | null; prefix?: boolean }) {
  const { t } = useTranslation("analysis");
  if (!value) return null;
  return <Tag tone={value === "lower" ? "ok-tint" : value === "higher" ? "ng-tint" : "neutral-tint"}>
    {prefix && t("compare.cost")} {t(value === "unclear" ? "compare.unclear" : `compare.costTag.${value}`)}</Tag>;
}

/** A column's name over its numbers; one that can be pressed puts the rows in its order (`order`: they are, the most or the least first). */
export const ColumnName = ({ label, order, onPress }: { label: string; order?: "down" | "up"; onPress?: () => void }) => onPress
  ? <button type="button" onClick={onPress}
    className={cn("-mx-1.5 min-h-7 w-[calc(100%+--spacing(3))] rounded-control px-1.5 text-end [word-break:auto-phrase] hover:text-ink pointer-coarse:min-h-9", PRESS, order && "font-semibold text-ink")}>
    {label}{order && <span aria-hidden>{order === "down" ? "\u00a0↓" : "\u00a0↑"}</span>}</button>
  : <span className="[word-break:auto-phrase]">{label}</span>;

/** `group`: what this column and those beside it with the same one are parts of; it stands over their names. */
export type Column<T> = { key: string; label: string; group?: string; cell: (row: T) => ReactNode; sort?: (row: T) => number | null };
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_repeat(var(--n),minmax(5.5rem,7.5rem))] gap-x-3 @max-pane-md/analysis:grid-cols-[repeat(var(--n),minmax(0,1fr))] @max-pane-md/analysis:gap-x-2";
const NAME = "min-w-0 @max-pane-md/analysis:col-span-full";
/** Few short numbers beside a name that a narrow page has room for too: one line to a row. */
const INLINE = "@max-pane-md/analysis:grid-cols-[minmax(0,1fr)_repeat(var(--n),4rem)]";
/** Rows that open or lead on end with a column for their mark; where the name has a line of its own, the mark ends that line. */
const MARKED = "grid-cols-[minmax(0,1fr)_repeat(var(--n),minmax(5.5rem,7.5rem))_--spacing(3.5)]", MARKED_INLINE = "@max-pane-md/analysis:grid-cols-[minmax(0,1fr)_repeat(var(--n),4rem)_--spacing(3.5)]";
const NAME_LINE = "@max-pane-md/analysis:col-span-full @max-pane-md/analysis:row-start-1";

/** The columns with those of one group together. */
function grouped<T>(columns: Column<T>[]) {
  const groups: { name?: string; columns: Column<T>[] }[] = [];
  for (const column of columns) {
    const last = groups.at(-1);
    if (last && column.group && last.name === column.group) last.columns.push(column);
    else groups.push({ name: column.group, columns: [column] });
  }
  return groups;
}

const useOpenRows = (table: string) => useKept<readonly string[]>(`${table}:open`, []);
/** Opens a row of the table of this name and goes to it: the way there from a mark that stands for the row. */
export function useOpenRow(table: string) {
  const [open, setOpen] = useOpenRows(table);
  return (key: string) => {
    if (!open.includes(key)) setOpen([...open, key]);
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[role="table"][aria-label="${CSS.escape(table)}"] [data-compare-row="${CSS.escape(key)}"]`);
      row?.scrollIntoView({ block: "center" });
      row?.focus({ preventScroll: true });
    });
  };
}

/**
 * Things compared row by row: a press on a column's name puts the rows in its order, a press on a row opens what stands
 * behind it (`detail`) or goes there (`go`), its mark at the end of the row, so the marks stand on one edge down the rows. Where the page has no room for a name beside the numbers, the name takes a line of its own.
 */
export function CompareTable<T>({ label, heading, columns, rows, rowKey, name, note, detail, go, faint, inline, sort: first, onSort }: {
  label: string; heading: string; columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string; name: (row: T) => ReactNode;
  note?: (row: T) => ReactNode; detail?: (row: T) => ReactNode; go?: (row: T) => void; faint?: (row: T) => boolean;
  /** The numbers stay beside the name on a narrow page. */
  inline?: boolean;
  /** The column the rows start in the order of; with `onSort` they come in it already, and another is asked for. */
  sort?: string; onSort?: (key: string) => void;
}) {
  const [own, setOwn] = useKept(`${label}:order`, { key: first, down: true });
  const sort = onSort ? { key: first, down: true } : own;
  const press = (key: string) => onSort ? onSort(key) : setOwn({ key, down: own.key === key ? !own.down : true });
  // Each row opens and closes by itself: another one closing above would carry the pressed row out of sight.
  const [open, setOpen] = useOpenRows(label);
  const turn = (key: string) => setOpen(open.includes(key) ? open.filter(each => each !== key) : [...open, key]);
  const marked = !!(detail || go);
  const grid = cn(COLUMNS, inline && INLINE, marked && MARKED, marked && inline && MARKED_INLINE), nameRoom = inline ? "min-w-0" : NAME;
  const headOf = (column: Column<T>) => <span key={column.key} role="columnheader" aria-sort={sort.key !== column.key ? undefined : sort.down ? "descending" : "ascending"} className="min-h-7 content-center text-end pointer-coarse:min-h-9">
    {column.group && <span className="sr-only">{column.group} </span>}
    <ColumnName label={column.label} order={sort.key !== column.key ? undefined : sort.down ? "down" : "up"} onPress={column.sort && (() => press(column.key))} />
  </span>;
  const by = columns.find(column => column.key === sort.key)?.sort;
  // A row with too few to judge (`faint`), then one with nothing to order by, stands last whichever way the rows go.
  const ordered = by && !onSort ? [...rows].sort((a, b) => {
    const few = Number(!!faint?.(a)) - Number(!!faint?.(b));
    if (few) return few;
    const x = by(a), y = by(b);
    return x === null || y === null ? Number(x === null) - Number(y === null) : (y - x) * (sort.down ? 1 : -1);
  }) : rows;
  // The names stay at the top while the rows pass under them. What an opened row holds passes over them instead: it has
  // numbers and names of its own, which these would misname.
  // Its ground is on what the unfolding clips, not on the body: the body stands at its full height from the start, and
  // would blank the rows below until they had moved clear.
  return <div role="table" aria-label={label} style={{ "--n": columns.length } as CSSProperties} className="text-sm">
    <div role="row" className={cn(grid, "stick-bar z-1 items-end border-b border-line bg-surface pb-1 text-xs text-soft")}>
      <span role="columnheader" className={cn(nameRoom, "min-h-7 content-center pointer-coarse:min-h-9", !inline && "@max-pane-md/analysis:sr-only")}>{heading}</span>
      {grouped(columns).map(group => !group.name ? group.columns.map(headOf)
        : <span key={group.columns[0]!.key} role="presentation" className="grid grid-cols-subgrid items-end" style={{ gridColumn: `span ${group.columns.length}` }}>
          <span aria-hidden className="col-span-full border-b border-line pt-1 pb-0.5 text-center">{group.name}</span>
          {group.columns.map(headOf)}
        </span>)}
    </div>
    {ordered.map(row => {
      const key = rowKey(row), act = detail ? () => turn(key) : go && (() => go(row));
      const cells = (mark: ReactNode) => <>
        <span role="cell" className={cn(nameRoom, marked && !inline && cn(NAME_LINE, "@max-pane-md/analysis:pe-6"))}>
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 font-medium [overflow-wrap:anywhere]">{name(row)}</span>
          {note && <span className="block text-xs text-soft">{note(row)}</span>}
        </span>
        {columns.map(column => <span key={column.key} role="cell" className="text-end tabular-nums">{column.cell(row)}</span>)}
        {marked && <span aria-hidden className={cn("text-end", !inline && NAME_LINE)}>{mark}</span>}
      </>;
      const look = cn(grid, "items-baseline gap-y-1 py-2 text-start", faint?.(row) && "text-soft");
      const pressed = { type: "button", role: "row", "data-compare-row": key, onClick: act, className: cn(look, "narrow:min-h-11", LINED_ROW) } as const;
      return <div key={key} role="rowgroup" className="border-b border-line">
        {detail ? <OpeningRow open={open.includes(key)} name={key} press={pressed} cells={cells} detail={() => detail(row)} />
          : go ? <button {...pressed}>{cells(<OpenMark />)}</button> : <div role="row" className={look}>{cells(null)}</div>}
      </div>;
    })}
  </div>;
}

/** A row of a table and what a press on it opens. */
function OpeningRow({ open, name, press, cells, detail }: { open: boolean; name: string; press: ComponentProps<"button">; cells: (mark: ReactNode) => ReactNode; detail: () => ReactNode }) {
  const id = useId(), opening = useOpening(open);
  return <>
    <button {...press} aria-expanded={open} aria-busy={opening.busy || undefined} aria-controls={id}>{cells(<TextMark><DisclosureChevron open={open} busy={opening.waited} /></TextMark>)}</button>
    <OpeningBody id={id} opening={opening} swap=""><div className="relative z-2 border-s-2 border-line bg-surface ps-3 pb-3"><KeptIn name={name}>{detail()}</KeptIn></div></OpeningBody>
  </>;
}

/** Words about the numbers beside them: quiet, breaking between phrases. */
export const Note = ({ className, children }: { className: string; children: ReactNode }) =>
  <p className={cn("text-pretty text-soft [word-break:auto-phrase]", className)}>{children}</p>;

/** A part of a comparing tab: its name, what its numbers are, and the numbers. */
export function Section({ name, aside, note, info, children }: { name: string; aside?: ReactNode; note?: ReactNode; info?: ReactNode; children: ReactNode }) {
  return <section data-analysis-section={name} className="border-t border-line pt-4 pb-8">
    <div className="flex flex-wrap items-baseline justify-between gap-x-4"><BlockTitle name={name} info={info} size="large" />{aside && <span className="ms-auto text-sm text-soft">{aside}</span>}</div>
    {note && <Note className="mb-3 text-sm">{note}</Note>}
    {children}
  </section>;
}

/** What an amount of money does not hold, told where the amount is explained: work with no known price is left out, work with no usage on record is told for less. `runs`: the amount is counted by launch. */
export function CostGaps({ unpriced = 0, unrecorded = 0, runs }: { unpriced?: number; unrecorded?: number; runs?: boolean }) {
  const { t } = useTranslation("analysis");
  if (!unpriced && !unrecorded) return null;
  return <>{unpriced > 0 && <p>{t(runs ? "compare.unpricedRuns" : "compare.unpriced", { count: unpriced })}</p>}{unrecorded > 0 && <p>{t(runs ? "compare.unrecordedRuns" : "compare.unrecorded", { count: unrecorded })}</p>}</>;
}

/** One answer of a comparison, by what it compares. A component reads one `by` only, so a stand-in answer is of it too. */
export const pagesOf = <By extends CompareView["by"]>(data: unknown, _by: By) => (data as { pages: Extract<CompareView, { by: By }>[] }).pages;

/** One task behind a compared number: how it went, its title and what it cost. */
export function WorkLines({ rows }: { rows: CompareWork[] }) {
  const { t } = useTranslation("analysis");
  return <ul>{rows.map(row => <li key={`${row.task}-${row.title}`}>
    <TaskLink task={row.task} title={row.title} note={<span className={row.good ? "text-done" : "text-(--sent-back)"}>
      {row.ng === null ? t(row.good ? "overview.metric.withoutCorrection" : "compare.work.corrected") : row.good ? "OK" : t("compare.work.ng", { count: row.ng })}</span>}>
      <b className="shrink-0 text-xs font-medium tabular-nums">{usd(row.cost)}</b>
    </TaskLink>
  </li>)}</ul>;
}

export type Point = { key: string; count: number; share: number; ratio: number };
const RATIOS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50];
/** What the cost of work of one size is told as: times the median of that size. */
export const times = (value: number, unit: string) => `${decimalText(value, value < 9.95 ? 1 : 0)}${unit}`;

/** A model's name short enough to stand beside its dot, without who provides it, its start and its effort kept; the dot says it whole. */
const NAME_LETTERS = 20;
export function shortName(model: string) {
  const name = model.replace(/^(.*\/)?(claude-)?/, "");
  return name.length <= NAME_LETTERS ? name : `${name.slice(0, 10)}…${name.slice(10 - NAME_LETTERS + 1)}`;
}

/**
 * Each model by its quality (up) and what it costs for work of the same size (right); a dot is as large as its work, and
 * opens the model's row (`open`). `left`: those it cannot place.
 */
export function Scatter({ points, left: missing, yName, xName, open }: { points: Point[]; left: string[]; yName: string; xName: string; open: (key: string) => void }) {
  const { t } = useTranslation("analysis");
  const box = useRef<HTMLDivElement>(null);
  const width = useWidthBucket<number>(box, given => Math.round((given || 600) / 20) * 20, { source: "client" });
  const height = 240, left = 36, right = 8;
  const low = Math.min(...points.map(point => point.ratio)) * 0.75, high = Math.max(...points.map(point => point.ratio)) * 1.35;
  const shares = points.map(point => point.share * 100);
  const floor = Math.max(0, Math.floor((Math.min(...shares) - 6) / 10) * 10), roof = Math.min(100, Math.ceil((Math.max(...shares) + 6) / 10) * 10);
  const step = roof - floor > 50 ? 20 : 10;
  const x = (ratio: number) => left + Math.log(ratio / low) / Math.log(high / low) * (width - left - right);
  const y = (share: number) => 8 + (1 - (share * 100 - floor) / (roof - floor)) * (height - 16);
  const radius = (count: number) => Math.max(5, Math.min(16, Math.sqrt(count) * 1.6));
  const labels = placeLabels(points.map(point => ({ key: point.key, name: shortName(point.key), x: x(point.ratio), y: y(point.share), r: radius(point.count) })), { left, width, height });
  const unit = t("compare.times");
  return <figure className="mb-5">
    <figcaption className="flex justify-between gap-3 text-xs text-soft"><span>↑ {yName} %</span><span>{t("compare.dotSize")}</span></figcaption>
    <div ref={box} {...TIP_NEAREST} className="relative mt-1" style={{ height: height + 18 }}>
      {Array.from({ length: Math.floor((roof - floor) / step) + 1 }, (_, at) => floor + at * step).map(mark => <span key={mark} aria-hidden
        className="absolute inset-x-0 border-t border-line text-xs text-soft" style={{ top: y(mark / 100), marginInlineStart: left }}>
        <span className="absolute end-full -translate-y-1/2 pe-1.5">{mark}</span></span>)}
      {RATIOS.filter(mark => mark >= low && mark <= high).map(mark => <span key={mark} aria-hidden className="absolute -translate-x-1/2 text-xs whitespace-nowrap text-soft"
        style={{ left: x(mark), top: height }}>{mark}{unit}</span>)}
      {points.map(point => <button key={point.key} {...tipOpens([point.key, `${yName} ${share(point.share)}`, `${xName} ${times(point.ratio, unit)}`, format("tasks", point.count)].join("\n"), t("compare.openRow"), () => open(point.key))}
        className="absolute -translate-1/2 cursor-pointer rounded-full bg-series-1/80 ring-2 ring-surface pointer-coarse:before:absolute pointer-coarse:before:-inset-3 pointer-coarse:before:content-['']"
        style={{ left: x(point.ratio), top: y(point.share), width: radius(point.count) * 2, height: radius(point.count) * 2 }} />)}
      <svg aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-60 w-full overflow-visible stroke-muted">
        {labels.map(({ key, line }) => line && <line key={key} {...line} />)}</svg>
      {labels.map(label => <span key={label.key} aria-hidden className="pointer-events-none absolute -translate-y-1/2 text-xs whitespace-nowrap text-ink"
        style={{ left: label.x, top: label.y }}>{label.name}</span>)}
    </div>
    <div className="flex justify-between gap-3 text-xs text-soft" style={{ marginInlineStart: left }}><span>← {t("compare.cheaper")}</span><span>{xName}</span><span>{t("compare.dearer")} →</span></div>
    {missing.length > 0 && <p className="mt-1 text-xs text-soft">{t("compare.notPlaced", { models: missing.join(t("rules.join")) })}</p>}
  </figure>;
}

const AWAY = [28, 44, 60, 80, 104, 132, 164, 196];
/**
 * Names beside their dots where they cover neither a dot nor another name and no other dot is nearer; one with no such
 * room stands off, a line from its dot to it that crosses no name. In a crowd a name may lie on a dot, never on another name.
 */
export function placeLabels(dots: { key: string; name: string; x: number; y: number; r: number }[], { left, width, height }: { left: number; width: number; height: number }) {
  const letter = 6.4, half = 8;
  type Box = { x0: number; x1: number; y0: number; y1: number };
  const meet = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
  /** From a name to the edge of a dot. */
  const gap = (room: Box, dot: { x: number; y: number; r: number }) =>
    Math.hypot(Math.max(room.x0 - dot.x, 0, dot.x - room.x1), Math.max(room.y0 - dot.y, 0, dot.y - room.y1)) - dot.r;
  const marks: Box[] = dots.map(dot => ({ x0: dot.x - dot.r, x1: dot.x + dot.r, y0: dot.y - dot.r, y1: dot.y + dot.r }));
  const names: Box[] = [], lines: Box[] = [];
  const out: { key: string; name: string; x: number; y: number; line?: { x1: number; y1: number; x2: number; y2: number } }[] = [];
  // The longest first: it has the fewest places to go.
  for (const dot of [...dots].sort((a, b) => b.name.length - a.name.length)) {
    const wide = dot.name.length * letter, beside = dot.r + 5;
    const spot = (x: number, y: number, line?: { x1: number; y1: number; x2: number; y2: number }) => ({ x, y, line, room: { x0: x, x1: x + wide, y0: y - half, y1: y + half },
      // The line as the points it passes, close enough together that no name fits between two.
      steps: line ? Array.from({ length: 16 }, (_, at) => ({ x: line.x1 + (line.x2 - line.x1) * at / 16, y: line.y1 + (line.y2 - line.y1) * at / 16 }))
        .map(({ x, y }) => ({ x0: x - 1, x1: x + 1, y0: y - 1, y1: y + 1 })) : [] });
    const near = [[beside, 0], [-beside - wide, 0], [-wide / 2, -beside - half], [-wide / 2, beside + half], [beside, 14], [beside, -14], [-beside - wide, 14], [-beside - wide, -14],
      [Math.max(left - dot.x, dot.r - wide), beside + half], [Math.max(left - dot.x, dot.r - wide), -beside - half]].map(([dx, dy]) => spot(dot.x + dx!, dot.y + dy!));
    const off = AWAY.flatMap(far => [-1, 1].flatMap(way => [-wide / 2, 0, -wide, 16, -wide - 16].map(dx => {
      const x = Math.min(Math.max(dot.x + dx, left), width - wide), y = dot.y + way * far;
      return spot(x, y, { x1: dot.x, y1: dot.y, x2: Math.min(Math.max(dot.x, x), x + wide), y2: y - way * half });
    })));
    const free = [...near, ...off].filter(({ x, y, room, steps }) => x >= left && x + wide <= width && y >= half && y <= height - half
      && ![...names, ...lines].some(box => meet(room, box)) && !steps.some(step => names.some(name => meet(step, name))));
    const clear = free.filter(({ room }) => !marks.some(mark => meet(room, mark)));
    // Without a line a name is read as that of the dot nearest to it.
    const at = clear.find(({ room, line }) => line || !dots.some(other => other !== dot && gap(room, other) < gap(room, dot))) ?? clear[0] ?? free[0];
    if (!at) continue;
    names.push(at.room);
    lines.push(...at.steps);
    out.push({ key: dot.key, name: dot.name, x: at.x, y: at.y, line: at.line });
  }
  return out;
}
