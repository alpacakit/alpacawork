import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useHoverCardInteraction, useHoverCardTarget } from "@/components/ui/hover-card";
import { Icon } from "@/components/ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TextMark } from "@/components/ui/text-mark";
import { tokenStep } from "@/domain/tokens";
import { cn } from "@/lib/utils";
import { watchCut } from "@/lib/words-cut";
import { useNarrow } from "@/state/view-store";
import type { Head } from "./contract";
import { format, type Kind } from "./format";
import { MarkRoom, OPEN, OpenMark } from "./parts";
import type { DrilldownSelection, ListPlace } from "./place";
import { BarChart, ChartGroup, ChartMarks, DayAxis, LineChart, Parts, Row, lineTop, useLineLabel, useScale, type DayList, type LineScale, type RowSay, type SettingMarks } from "./rows";

export type OpenMetric = (selection: DrilldownSelection) => void;
export type OpenList = (list: ListPlace) => void;

export function InfoCard({ name, inline = false, children }: { name: string; children: ReactNode;
  /** After a name in a line of text: the button takes the mark's own size, so the line keeps its height. A press reaches past it. */
  inline?: boolean }) {
  const { t } = useTranslation("analysis");
  const narrow = useNarrow();
  const [shown, setShown] = useState(false);
  const card = useRef<HTMLDivElement | null>(null);
  useHoverCardTarget(card, shown && !narrow);
  const hover = useHoverCardInteraction<HTMLButtonElement>({
    enabled: !narrow, shown, card, open: () => setShown(true), close: () => setShown(false),
  });
  return <Popover open={shown} onOpenChange={setShown}>
    <PopoverTrigger
      asChild
      {...hover.handlers}
      type="button"
      onFocus={event => { if (!narrow && event.currentTarget.matches(":focus-visible")) setShown(true); }}
      onClick={event => { if (!narrow && event.currentTarget.matches(":focus-visible")) event.preventDefault(); }}
      aria-label={t("overview.infoLabel", { name })}
    >
      <Button variant="quiet" size="icon" className={cn("shrink-0", inline && "ms-1 size-4")}>
        <Icon name="info" className="size-4" />
      </Button>
    </PopoverTrigger>
    <PopoverContent ref={card} onPointerEnter={hover.cancel} onPointerLeave={narrow ? undefined : hover.leave}
      onOpenAutoFocus={event => { if (!narrow) event.preventDefault(); }}
      onCloseAutoFocus={event => { if (!narrow) event.preventDefault(); }}>
      <div className="flex items-start justify-between gap-3">
        <div className="font-semibold">{name}</div>
        <Button type="button" variant="quiet" size="icon" aria-label={t("overview.closeInfo")}
          className="-me-1 -mt-1" onClick={() => setShown(false)}><Icon name="close" className="size-3" /></Button>
      </div>
      <div className="mt-1 space-y-2 text-sm text-pretty text-soft [word-break:auto-phrase]">{children}</div>
    </PopoverContent>
  </Popover>;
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
    {(cut || whole) && <button type="button" aria-expanded={whole} onClick={() => setWhole(!whole)}
      className="touch-target-y rounded-control text-xs text-muted hover:text-ink hover:underline">{t(whole ? "coordinatorCard.messageShort" : "coordinatorCard.messageWhole")}</button>}
  </>;
}

export function LayerTitle({ name, children }: { name: string; children?: ReactNode }) {
  const { t } = useTranslation("analysis");
  return <h2 className="mt-8 mb-3 text-lg font-semibold text-ink">{t(`overview.layer.${name}`)}
    {children && <span className="ms-2 text-xs font-normal text-soft">{children}</span>}</h2>;
}

export function BlockTitle({ name, info }: { name: string; info?: ReactNode }) {
  const { t, i18n } = useTranslation("analysis");
  // A section whose title says it all has no words of its own.
  const title = t(`overview.row.${name}`), key = `overview.info.${name}`, words = i18n.exists(key, { ns: "analysis" }) && t(key);
  return <div className="mb-3 flex items-center gap-1.5 narrow:min-h-(--control) narrow:gap-0">
    <h3 className="text-base font-semibold">{title}</h3>
    {(words || info) && <InfoCard name={title}>{words && <p>{words}</p>}{info}</InfoCard>}
  </div>;
}

/** A named number. A count that can open its tasks passes `open` even while it has none, so its row keeps one height. */
export function Figure(props: { label: ReactNode; value: ReactNode; open?: () => void }) {
  const { label, value, open } = props;
  const id = useId();
  const number = "min-w-0 text-end font-medium tabular-nums [overflow-wrap:anywhere]";
  const room = "min-h-7 pointer-coarse:min-h-9";
  return <span className="grid min-w-0 grid-cols-[minmax(0,1fr)_fit-content(60%)] items-baseline gap-x-1 py-0.5 text-sm">
    <span id={id} className="min-w-0 text-muted [overflow-wrap:anywhere]">{label}</span>
    {open ? <button type="button" onClick={open} aria-labelledby={`${id} ${id}-value`}
      className={cn(OPEN, number, room, "grid grid-cols-[minmax(0,1fr)_auto]")}>
      <span id={`${id}-value`} className="min-w-0 whitespace-normal">{value}</span><OpenMark />
    </button> : <span className={cn(number, "pe-4", "open" in props && room)}>{value}</span>}
  </span>;
}

export function More({ show, pending, next }: { show: boolean; pending: boolean; next: () => void }) {
  const { t } = useTranslation("analysis");
  return show ? <Button type="button" variant="outline" disabled={pending} className="mt-3 self-start" onClick={next}>
    {t("overview.more")}
  </Button> : null;
}

export type ChartSeries = {
  name: string; color: string; total: number; values: number[];
  selection?: DrilldownSelection;
  label?: string;
};

export type ChartLine = { name: string; color?: string; values: (number | null)[]; format: (value: number) => string };
/** Lines read against each other: one chart of their own, on one scale (`top` where it is not theirs to set). */
export type LineGroup = { scale: LineScale; top?: number; lines: ChartLine[] };

export const colors = {
  good: "bg-done", choice: "bg-answered", change: "bg-reworked", stopped: "bg-stopped-part",
  first: "bg-turn", later: "bg-answered", muted: "bg-soft",
} as const;

const dayDrill = (drill: DrilldownSelection, from: string, to: string): DayList => ({ drill, from, to });

/**
 * One subject: its name and numbers on the left, its charts of the same days on the right. Lines stand over the bars in
 * charts of their own, never on a second scale of the same chart. Without bars a day's total is its first line's value.
 */
export function MetricTrend({ name, head, daily, series, lines = [], kind = "plain", headline, info, marks, selection, open, children }: {
  name: string; head: Head; daily: readonly { day: string }[]; series: ChartSeries[]; lines?: LineGroup[];
  kind?: Kind; headline?: ReactNode; info?: ReactNode; marks?: SettingMarks;
  selection?: DrilldownSelection; open: OpenMetric; children?: ReactNode;
}) {
  const { t } = useTranslation("analysis");
  const lineLabel = useLineLabel();
  const bins = useMemo(() => daily.map(({ day }) => ({ from: day, to: day, complete: day < head.today })), [daily, head.today]);
  const total = (at: number) => series.reduce((sum, item) => sum + (item.values[at] ?? 0), 0);
  const peak = daily.reduce((max, _, at) => Math.max(max, total(at)), 0);
  const tokenScale = kind === "tokens" ? tokenStep(peak) : null;
  const scale = useScale(peak, tokenScale?.at ?? (kind === "hours" ? 3_600_000 : 1),
    tokenScale?.unit ?? (kind === "hours" ? t("unit.hours") : ""), kind !== "hours" && !tokenScale);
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
    list: (bin, at) => selection && (series.length ? total(at) : all[0]!.values[at] !== null) ? dayDrill(selection, bin.from, bin.to) : null,
  };
  const group = <ChartGroup bins={bins} span={head.period} today={head.today} bucket="day" rows={[row]}
    open={entry => { if ("drill" in entry) open({ ...entry.drill, days: { from: entry.from, to: entry.to } }); }}>
    <Row row={0} left={<>
      <BlockTitle name={name} info={info} />
      {headline}
      <Parts items={series.map(item => ({
        color: item.color, name: item.name, value: item.label ?? format(kind, item.total),
        onOpen: item.selection && item.total ? () => open(item.selection!) : undefined,
      }))} line={all.map(line => ({ name: line.name, color: line.color, value: written(line, line.values.at(-1)) }))} />
      {children && <div className="mt-2">{children}</div>}
    </>}>
      {lines.map(({ scale: unit, top: given, lines: of }, index) => {
        const top = given ?? lineTop(of.flatMap(line => line.values), () => true);
        return <LineChart key={index} row={0} follow={index > 0} height="h-24 narrow:h-20" scale={lineLabel(unit, top)}
          lines={of.map(line => ({ label: line.name, color: line.color, values: line.values, top }))} />;
      })}
      {series.length > 0 && <BarChart row={0} follow={lines.length > 0} height="h-28 narrow:h-24" scale={kind === "money" ? { ...scale, label: format("money", scale.top) } : scale}
        values={at => series.map((item, index) => [item.color, item.values[at] ?? 0, index])} />}
      <DayAxis />
    </Row>
  </ChartGroup>;
  return marks === undefined ? group : <ChartMarks value={marks}>{group}</ChartMarks>;
}

/** Amounts side by side as bars on one scale, each with its number; one with tasks opens them. */
export function BarList({ items }: { items: { key: string; label: ReactNode; value: number; text: ReactNode; open?: () => void }[] }) {
  const most = Math.max(...items.map(item => item.value), 0) || 1;
  return <ul className="grid grid-cols-[fit-content(45%)_minmax(3rem,1fr)_auto] text-sm @max-[36rem]/analysis:grid-cols-[minmax(0,2fr)_minmax(3rem,3fr)_auto]">{items.map(({ key, label, value, text, open }) => {
    const cells = <>
      <span className="text-muted [overflow-wrap:anywhere] [word-break:auto-phrase]">{label}</span>
      <span className="h-2.5"><i style={{ width: `${value / most * 100}%` }} className="block h-full rounded-e-mark bg-turn" /></span>
      <span className="inline-flex items-baseline justify-end gap-0.5 text-end font-medium whitespace-nowrap tabular-nums">{text}{open ? <OpenMark /> : <MarkRoom />}</span>
    </>;
    const row = "col-span-full grid min-h-8 grid-cols-subgrid items-center gap-x-3 pointer-coarse:min-h-9";
    return <li key={key} className="col-span-full grid grid-cols-subgrid">{open
      ? <button type="button" onClick={open} className={cn(row, "hang group/open rounded-control text-start hover:bg-hover")}>{cells}</button>
      : <div className={row}>{cells}</div>}</li>;
  })}</ul>;
}

/** A way to another tab or screen, in words. */
export function LinkButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return <button type="button" onClick={onClick} className={cn(OPEN, "mt-2 min-h-7 text-sm whitespace-normal text-muted hover:text-ink pointer-coarse:min-h-9")}>
    <span className="text-start">{children}</span><OpenMark /></button>;
}

export function SectionSkeleton({ shape = "analysisSection" }: { shape?: "analysisSection" | "analysisRow" | "analysisOverview" | "analysisList" | "analysisRows" }) {
  const [began] = useState(() => performance.now());
  return <RegionSkeleton shape={shape} waitFrom={began} />;
}
