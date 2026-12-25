import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useHoverCardInteraction, useHoverCardTarget } from "@/components/ui/hover-card";
import { Icon } from "@/components/ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { tokenStep } from "@/domain/tokens";
import { cn } from "@/lib/utils";
import { useNarrow } from "@/state/view-store";
import type { Head } from "./contract";
import { format, type Kind } from "./format";
import { OPEN, OpenMark } from "./parts";
import type { DrilldownSelection, ListPlace } from "./place";
import { BarChart, ChartConditionChanges, ChartGroup, DayAxis, Parts, Row, lineTop, useLineLabel, useScale, type ConditionChangeMarks, type DayList, type LineScale, type RowSay } from "./rows";

export type OpenMetric = (selection: DrilldownSelection) => void;
export type OpenList = (list: ListPlace) => void;

export function InfoCard({ name, children }: { name: string; children: ReactNode }) {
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
      <Button variant="quiet" size="icon" className="shrink-0">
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
      <div className="mt-1 space-y-2 text-sm text-soft">{children}</div>
    </PopoverContent>
  </Popover>;
}

export function LayerTitle({ name }: { name: string }) {
  const { t } = useTranslation("analysis");
  return <h2 className="mb-3 pt-3 text-lg font-semibold text-ink">{t(`overview.layer.${name}`)}</h2>;
}

export function BlockTitle({ name, info }: { name: string; info?: ReactNode }) {
  const { t } = useTranslation("analysis");
  const title = t(`overview.row.${name}`);
  return <div className="mb-3 flex items-center gap-1.5">
    <h3 className="text-base font-semibold">{title}</h3>
    <InfoCard name={title}><p>{t(`overview.info.${name}`)}</p>{info}</InfoCard>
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

export type ChartLine = {
  name: string; color?: string; values: (number | null)[]; top?: number; scale?: LineScale;
  format?: (value: number) => string;
};

export const colors = {
  good: "bg-done", choice: "bg-answered", change: "bg-reworked", stopped: "bg-stopped-part",
  first: "bg-turn", later: "bg-answered", muted: "bg-soft",
} as const;

const dayDrill = (drill: DrilldownSelection, from: string, to: string): DayList => ({ drill, from, to });

export function MetricTrend({ name, head, daily, series, lines, kind = "plain", headline, info, conditionChanges, selection, open, children }: {
  name: string; head: Head; daily: readonly { day: string }[]; series: ChartSeries[]; lines?: ChartLine[];
  kind?: Kind; headline?: ReactNode; info?: ReactNode; conditionChanges?: ConditionChangeMarks;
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
  const text = (value: number | null) => value === null ? "—" : format(kind, value);
  const row: RowSay = {
    name: t(`overview.row.${name}`), total: at => text(total(at)),
    parts: at => series.map(item => ({
      color: item.color, name: item.name, value: text(item.values[at] ?? 0),
      list: item.selection && item.values[at] ? bin => dayDrill(item.selection!, bin.from, bin.to) : undefined,
    })),
    line: lines?.map(line => ({
      name: line.name, color: line.color, value: at => {
        const value = line.values[at] ?? null;
        return value === null ? "—" : line.format?.(value) ?? text(value);
      },
    })),
    list: (bin, at) => selection && total(at) ? dayDrill(selection, bin.from, bin.to) : null,
  };
  const chart = <><BarChart
    row={0} height="h-36 narrow:h-26" scale={scale}
    values={at => series.map((item, index) => [item.color, item.values[at] ?? 0, index])}
    overlay={lines?.map(line => {
      const top = line.top ?? lineTop(line.values, () => true);
      const bound = line.scale ? lineLabel(line.scale, top) : undefined;
      return { label: bound ? `${line.name} ${t("sep")} ${bound}` : line.name, top, values: line.values, color: line.color };
    })}
  /><DayAxis /></>;
  const group = <ChartGroup bins={bins} span={head.period} today={head.today} bucket="day" rows={[row]}
    open={entry => { if ("drill" in entry) open({ ...entry.drill, days: { from: entry.from, to: entry.to } }); }}>
    <Row row={0} left={<>
      <BlockTitle name={name} info={info} />
      {headline}
      <Parts items={series.map(item => ({
        color: item.color, name: item.name, value: item.label ?? text(item.total),
        onOpen: item.selection && item.total ? () => open(item.selection!) : undefined,
      }))} line={lines?.map(line => {
        const latest = line.values.at(-1) ?? null;
        return { name: line.name, color: line.color, value: latest === null ? "—" : line.format?.(latest) ?? text(latest) };
      })} />
      {children}
    </>}>
      {chart}
    </Row>
  </ChartGroup>;
  return conditionChanges === undefined ? group : <ChartConditionChanges value={conditionChanges}>{group}</ChartConditionChanges>;
}
