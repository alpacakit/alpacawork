import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { CapCentred, TextMark } from "@/components/ui/text-mark";
import { HelpTip } from "@/components/ui/tip";
import { tokenStep } from "@/domain/tokens";
import { cn } from "@/lib/utils";
import { watchCut } from "@/lib/words-cut";
import type { Head } from "./contract";
import { duration, format, partOf, shareOf, shortSpan, unitOf, word, type Kind } from "./format";
import { LINE, MarkRoom, OpenMark, PRESS_ROW } from "./parts";
import type { DrilldownSelection, ListPlace } from "./place";
import { BarChart, barPeak, ChartGroup, ChartChanges, DayAxis, drawnPast, LineLanes, Parts, Row, useScale, type Bin, type DayList, type LineScale, type RowSay, type DayChanges } from "./rows";

export type OpenMetric = (selection: DrilldownSelection) => void;
export type OpenList = (list: ListPlace) => void;

/** What a name on the screen means or counts: the app's info mark after it, opening the words under the same name. */
export function InfoCard({ name, children }: { name: string; children: ReactNode }) {
  const { t } = useTranslation("analysis");
  return <HelpTip label={t("overview.infoLabel", { name })} heading={name} align="start" className="w-80 text-sm">
    <div className="mt-1 space-y-2 text-pretty text-soft [word-break:auto-phrase]">{children}</div>
  </HelpTip>;
}

/** A name with its info mark after its last word, kept on that word's line however the name wraps. `shown`: the name as drawn. */
export function Explained({ name, shown = name, children }: { name: string; shown?: ReactNode; children: ReactNode }) {
  return <span>{shown}<span className="whitespace-nowrap">{"\u00a0"}<CapCentred><InfoCard name={name}>{children}</InfoCard></CapCentred></span></span>;
}

/** What the names on the screen mean, each after its colour where it has one: what an info card opens with. */
export function Meanings({ of }: { of: { key: string; name: string; color?: string }[] }) {
  const { t } = useTranslation("analysis");
  return <dl className="space-y-2">{of.map(({ key, name, color }) => <div key={key}>
    <dt className="flex items-baseline font-medium text-ink">{color && <TextMark className="me-1.5"><i aria-hidden className={cn("inline-block size-2 flex-none rounded-mark", color)} /></TextMark>}{name}</dt>
    <dd>{t(`overview.meaning.${key}`)}</dd></div>)}</dl>;
}

/** Words of any length kept to some lines (`lines`, a line-clamp), the rest shown on a press. */
export function CutText({ lines, className, children }: { lines: string; className?: string; children: string }) {
  const { t } = useTranslation("ui");
  const box = useRef<HTMLParagraphElement>(null);
  const [cut, setCut] = useState(false), [whole, setWhole] = useState(false);
  useEffect(() => whole || !box.current ? undefined : watchCut(box.current, setCut), [whole]);
  return <>
    <p ref={box} dir="auto" className={cn("[overflow-wrap:anywhere]", !whole && lines, className)}>{children}</p>
    {(cut || whole) && <Button type="button" variant="quiet" size="note" className="-ms-2" aria-expanded={whole} onClick={() => setWhole(!whole)}>
      {t(whole ? "coordinatorCard.messageShort" : "coordinatorCard.messageWhole")}</Button>}
  </>;
}

/**
 * The two sizes a heading of the analysis has: `large` for what divides a tab, `small` for a block inside it. A name inside
 * a block (`SubTitle`) is as large as the small one and lighter, so it never reads as another block.
 */
export const HEADING = { large: "text-lg font-semibold text-ink", small: "text-base font-semibold text-ink" } as const;

export function LayerTitle({ name, children }: { name: string; children?: ReactNode }) {
  const { t } = useTranslation("analysis");
  return <h2 className={cn(HEADING.large, "mt-8 mb-3")}>{t(`overview.layer.${name}`)}
    {children && <span className="ms-2 text-xs font-normal text-soft">{children}</span>}</h2>;
}

export function BlockTitle({ name, info, size = "small" }: { name: string; info?: ReactNode; size?: keyof typeof HEADING }) {
  const { t, i18n } = useTranslation("analysis");
  // A section whose title says it all has no words of its own.
  const title = t(`overview.row.${name}`), key = `overview.info.${name}`, words = i18n.exists(key, { ns: "analysis" }) && t(key);
  const heading = <h3 className="inline">{title}</h3>;
  return <div className={cn(HEADING[size], "mb-3")}>
    {words || info ? <Explained name={title} shown={heading}>{words && <p>{words}</p>}{info}</Explained> : heading}
  </div>;
}

/** The name of what stands under it inside a block: a list, a chart, a group of numbers. */
export const SubTitle = ({ className, children }: { className?: string; children: ReactNode }) =>
  <h4 className={cn("mb-1 text-base font-medium text-ink", className)}>{children}</h4>;

/** What goes with a number, quieter than it: what it is of, or what else is counted. Where the room is short it takes the next line. */
export const Aside = ({ children }: { children: ReactNode }) => <>{" "}<small className="text-xs font-normal whitespace-nowrap text-soft">{children}</small></>;

/** A number that nothing was counted for: no value, and the count (none) that says why. */
export const Uncounted = ({ kind = "tasks" }: { kind?: Kind }) => <>—<Aside>{format(kind, 0)}</Aside></>;

/**
 * Tokens and a time side by side, each by its name (トークン 19.4M  実行時間 30分), after how many times where that is
 * more than one; one not on record is left out, and with none there is null. A line breaks between them only, at a wide
 * space, which leaves nothing at its end.
 */
export function amounts({ times = 1, tokens, ms, time = "usage.runMs" }: { times?: number; tokens: number | null; ms: number | null; time?: "usage.runMs" | "time.ai" }) {
  const said = [times !== 1 && format("times", times), tokens !== null && `${word("usage.tokens")} ${format("tokens", tokens)}`, ms !== null && `${word(time)} ${duration(ms)}`].filter(each => each !== false);
  return said.length ? said.map((each, at) => <Fragment key={each}>{at > 0 && <span className="[word-spacing:0.75em]"> </span>}<span className="inline-block">{each}</span></Fragment>) : null;
}

/** A share with what it is of: 89% 85/95件. `of`: said otherwise than as a count. */
export const Rate = ({ part, whole, kind, of }: { part: number; whole: number; kind?: Kind; of?: string }) => whole
  ? <><b className="font-medium whitespace-nowrap">{shareOf(part, whole)}</b><Aside>{of ?? partOf(part, whole, kind)}</Aside></> : <Uncounted kind={kind} />;

/** A named number. A count that can open its tasks passes `open` even while it has none, so its row keeps one height. */
export function Figure(props: { label: ReactNode; value: ReactNode; open?: () => void }) {
  const { label, value, open } = props;
  const cells = <>
    <span className="min-w-0 text-muted [overflow-wrap:anywhere]">{label}</span>
    <span className="min-w-0 text-end font-medium tabular-nums [overflow-wrap:anywhere]">{value}</span>
    {open ? <OpenMark /> : <MarkRoom />}
  </>;
  // No wider than the eye goes across from a name to its number.
  const row = cn("grid grid-cols-[minmax(0,1fr)_fit-content(60%)_auto] content-center items-baseline gap-x-1 py-0.5 text-sm", LINE);
  return <span className="block min-w-0 max-w-lg">
    {open ? <button type="button" onClick={open} className={cn(row, PRESS_ROW)}>{cells}</button> : <span className={row}>{cells}</span>}
  </span>;
}

export type ChartSeries = {
  name: string; color: string; total: number; values: number[];
  selection?: DrilldownSelection;
  /** What stands for the total beside the name, and what goes with it. */
  label?: string; share?: string;
};

export type ChartLine = { name: string; color?: string; values: (number | null)[]; format: (value: number) => string;
  /** Its last value stands on the page already, so it is not said again beside the chart (which names the line itself). */
  told?: boolean };
/** Lines read against each other: one chart of their own, on one scale (`top` where it is not theirs to set). */
export type LineGroup = { scale: LineScale; top?: number; lines: ChartLine[] };

export const colors = {
  good: "bg-done", choice: "bg-answered", change: "bg-reworked", stopped: "bg-stopped-part", failed: "bg-error",
  /** One amount; the two or three fixed parts of one whole; the time that waits for you. */
  total: "bg-series-1", part1: "bg-step-1", part2: "bg-step-3", part3: "bg-step-5", you: "bg-turn", unknown: "bg-series-other",
} as const;
/** How long a task has waited for you: the orange of what waits for you, deeper the longer. */
export const ageColors = { under1Day: "bg-wait-age-1", from1To3Days: "bg-wait-age-2", from3To7Days: "bg-wait-age-3", atLeast7Days: "bg-wait-age-4" } as const;

const dayDrill = (drill: DrilldownSelection, from: string, to: string): DayList => ({ drill, from, to });

/**
 * One subject: its name and numbers on the left, its charts of the same days on the right. Lines stand over the bars in
 * charts of their own, never on a second scale of the same chart. Without bars a day's total is its first line's value.
 */
export function MetricTrend({ name, head, daily, series, lines = [], kind = "plain", headline, info, changes, dated, selection, open, children }: {
  name: string; head: Head; daily: readonly { day: string }[]; series: ChartSeries[]; lines?: LineGroup[];
  kind?: Kind; headline?: ReactNode; info?: ReactNode; changes?: DayChanges;
  /** It stands beside charts of other days: its own are said under its name. */
  dated?: boolean;
  /** What a press on a day opens: every chart leads to its tasks. */
  selection: DrilldownSelection; open: OpenMetric; children?: ReactNode;
}) {
  const { t } = useTranslation("analysis");
  const bins = useMemo(() => daily.map(({ day }) => ({ from: day, to: day, complete: day < head.today })), [daily, head.today]);
  const total = (at: number) => series.reduce((sum, item) => sum + (item.values[at] ?? 0), 0);
  const peak = barPeak(daily.map((_, at) => total(at)));
  const tokenScale = kind === "tokens" ? tokenStep(peak) : null;
  const scale = useScale(peak, tokenScale?.at ?? (kind === "hours" ? 3_600_000 : 1),
    tokenScale?.unit ?? (kind === "plain" || kind === "money" || kind === "percent" || kind === "tokens" ? "" : unitOf(kind)), kind !== "hours" && !tokenScale);
  const written = (line: ChartLine, value: number | null | undefined) => value === null || value === undefined ? "—" : line.format(value);
  const all = lines.flatMap(group => group.lines);
  const said = series.length ? all : all.slice(1);
  const row: RowSay = {
    name: t(`overview.row.${name}`), total: at => series.length ? format(kind, total(at)) : written(all[0]!, all[0]!.values[at]),
    parts: at => series.map(item => ({
      color: item.color, name: item.name, value: format(kind, item.values[at] ?? 0),
      list: item.selection && item.values[at] ? bin => dayDrill(item.selection!, bin.from, bin.to) : undefined,
    })),
    line: said.map(line => ({ name: line.name, color: line.color, value: at => written(line, line.values[at]) })),
    list: (bin, at) => (series.length ? total(at) : all[0]!.values[at] !== null) ? dayDrill(selection, bin.from, bin.to) : null,
  };
  const group = <ChartGroup bins={bins} span={head.period} today={head.today} bucket="day" rows={[row]}
    open={entry => { if ("drill" in entry) open({ ...entry.drill, days: { from: entry.from, to: entry.to } }); }}>
    <Row row={0} left={<>
      <BlockTitle name={name} info={info} />
      {dated && <DrawnDays bins={bins} span={head.period} className="-mt-2 mb-2" />}
      {headline}
      <Parts items={series.map(item => ({
        color: item.color, name: item.name, value: item.label ?? format(kind, item.total), share: item.share,
        onOpen: item.selection && item.total ? () => open(item.selection!) : undefined,
      }))} line={all.filter(line => !line.told).map(line => ({ name: line.name, color: line.color, value: written(line, line.values.at(-1)) }))} />
      {children && <div className="mt-2">{children}</div>}
    </>}>
      <LineLanes row={0} height="h-24 narrow:h-20" lanes={lines.map(({ lines: of, ...lane }) => ({ ...lane, lines: of.map(({ name, color, values }) => ({ label: name, color, values })) }))} />
      {series.length > 0 && <BarChart row={0} follow={lines.length > 0} height="h-28 narrow:h-24" scale={kind === "money" ? { ...scale, label: format("money", scale.top) } : scale}
        values={at => series.map((item, index) => [item.color, item.values[at] ?? 0, index])} />}
      <DayAxis />
    </Row>
  </ChartGroup>;
  return changes === undefined ? group : <ChartChanges value={changes}>{group}</ChartChanges>;
}

/** The days a chart is drawn over; where the chosen ones are a part of them, that they are the framed ones. */
export function DrawnDays({ bins, span, className }: { bins: readonly Bin[]; span: { from: string; to: string }; className?: string }) {
  const { t } = useTranslation("analysis");
  const days = shortSpan(bins[0]!.from, bins.at(-1)!.to);
  return <p className={cn("text-xs text-soft", className)}>{t(drawnPast(bins, span) ? "chart.drawnPast" : "chart.chosen", { days })}</p>;
}

/** Amounts side by side as bars on one scale, each with its number; one with tasks opens them. */
export function BarList({ items }: { items: { key: string; label: ReactNode; value: number; text: ReactNode; color?: string; open?: () => void }[] }) {
  const most = Math.max(...items.map(item => item.value), 0) || 1;
  return <ul className="grid grid-cols-[fit-content(45%)_minmax(3rem,1fr)_auto] text-sm @max-pane-sm/analysis:grid-cols-[fit-content(40%)_minmax(3rem,1fr)_auto]">{items.map(({ key, label, value, text, color, open }) => {
    const cells = <>
      <span className="text-muted [overflow-wrap:anywhere] [word-break:auto-phrase]">{label}</span>
      <span className="h-2.5"><i style={{ width: `${value / most * 100}%` }} className={cn("block h-full rounded-e-mark", color ?? colors.total)} /></span>
      <span className="inline-flex items-baseline justify-end gap-0.5 text-end font-medium whitespace-nowrap tabular-nums"><span>{text}</span>{open ? <OpenMark /> : <MarkRoom />}</span>
    </>;
    const row = cn("col-span-full grid grid-cols-subgrid items-center gap-x-3", LINE);
    return <li key={key} className="col-span-full grid grid-cols-subgrid">{open
      ? <button type="button" onClick={open} className={cn(row, PRESS_ROW)}>{cells}</button>
      : <div className={row}>{cells}</div>}</li>;
  })}</ul>;
}

/** What leaves this tab for another one, or for another screen: a button that names where it goes. */
export const LinkButton = ({ onClick, children }: { onClick: () => void; children: ReactNode }) =>
  <Button type="button" variant="outline" size="small" onClick={onClick} className="mt-2 max-w-full py-1.5 text-start whitespace-normal">{children}</Button>;

export function SectionSkeleton({ shape = "analysisSection" }: { shape?: "analysisSection" | "analysisRow" | "analysisOverview" | "analysisList" | "analysisRows" }) {
  const [began] = useState(() => performance.now());
  return <RegionSkeleton shape={shape} waitFrom={began} />;
}
