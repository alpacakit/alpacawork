import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Seg } from "@/components/ui/tabs";
import { tokenStep } from "@/domain/tokens";
import type { Bucket, Head } from "./contract";
import { format, type Kind } from "./format";
import { useKeptEverywhere } from "./kept";
import { DrawnDays, SubTitle, type ChartLine, type OpenList, type OpenMetric } from "./OverviewParts";
import type { CompareFilters, ListPlace, Span } from "./place";
import { BarChart, barPeak, ChartGroup, DayAxis, LineLanes, Parts, Row, useScale, type Bin, type LineScale, type RowSay } from "./rows";

export type AnalysisDetailProps = { project: string | null; span: Span; openList: OpenList; open: OpenMetric };
/** What each tab of the face is given. */
export type TabProps = AnalysisDetailProps & { filters: CompareFilters; root: HTMLElement | null };
type DetailList = Omit<ListPlace, "days">;
export type DetailSeries = {
  label: string;
  color: string;
  total?: number | null;
  values: readonly (number | null)[];
  list?: DetailList;
};

/** The bins the histories are drawn by, one for all of them: they are read beside each other. */
export const useBucket = () => useKeptEverywhere<Bucket>("bucket", "day");
export function DetailBinControl({ bucket, onChange }: { bucket: Bucket; onChange: (bucket: Bucket) => void }) {
  const { t } = useTranslation("analysis");
  return <Seg label={t("bucket.label")} value={bucket} onChange={onChange}
    items={[["day", t("bucket.day")], ["week", t("bucket.week")], ["month", t("bucket.month")]]} />;
}

export function DetailTrend({ title, head, bucket, bins, series, lines, list, proportional, kind = "plain", openList }: {
  title: string; head: Head; bucket: Bucket; bins: readonly Bin[]; series: readonly DetailSeries[];
  kind?: Kind; list?: DetailList; openList: OpenList; proportional?: boolean;
  lines?: (ChartLine & { scale: LineScale; top?: number; summary?: string; /** The tasks each point rests on. */ base?: readonly number[] })[];
}) {
  const { t } = useTranslation("analysis");
  const columns = useMemo(() => [...bins], [bins]);
  const total = (at: number) => {
    let sum: number | null = null;
    for (const item of series) {
      const value = item.values[at];
      if (value != null) sum = (sum ?? 0) + value;
    }
    return sum;
  };
  const peak = barPeak(bins.map((_, at) => total(at) ?? 0));
  const tokenScale = kind === "tokens" ? tokenStep(peak) : null;
  const scale = useScale(peak, tokenScale?.at ?? (kind === "hours" ? 3_600_000 : kind === "percent" ? 0.01 : 1),
    tokenScale?.unit ?? (kind === "hours" ? t("unit.hours") : kind === "percent" ? "%" : ""), kind !== "hours" && !tokenScale);
  const display = (value: number | null | undefined) => value == null ? "—" : format(kind, value);
  const listFor = (bin: Bin, list: DetailList) => ({ ...list, from: bin.from, to: bin.to });
  const lineValue = (line: ChartLine, at: number) => {
    const value = line.values[at];
    return value == null ? "—" : line.format(value);
  };
  const row: RowSay = {
    name: title,
    total: at => display(total(at)),
    parts: at => {
      const sum = total(at);
      return series.map(({ color, label, values, list }) => ({
        color, name: label, value: display(values[at]),
        list: list && values[at] ? bin => listFor(bin, list) : undefined,
        share: proportional && sum ? format("percent", (values[at] ?? 0) / sum) : undefined,
      }));
    },
    line: lines?.map(line => ({
      name: line.name, color: line.color, value: at => lineValue(line, at),
      base: line.base ? at => format("tasks", line.base?.[at] ?? 0) : undefined,
    })),
    list: (bin, at) => {
      const target = list ?? (series.length === 1 ? series[0]?.list : undefined);
      return target && total(at) ? listFor(bin, target) : null;
    },
  };
  return <ChartGroup bins={columns} span={head.period} today={head.today} bucket={bucket} rows={[row]}
    open={entry => {
      if ("drill" in entry) return;
      const { from, to, set, value, group = null, member = null, filter } = entry;
      openList({ set, value, group, member, filter, days: { from, to } });
    }}>
    <Row row={0} left={<>
      <SubTitle className="mb-0">{title}</SubTitle>
      <DrawnDays bins={bins} span={head.period} className="mb-2" />
      <Parts items={series.map(({ label, color, total, list }) => ({
        name: label, color, value: total === undefined ? undefined : display(total),
        onOpen: total && list ? () => openList({ ...list, days: head.period }) : undefined,
      }))} line={lines?.map(line => ({ name: line.name, color: line.color, value: line.summary }))} />
    </>}>
      <LineLanes row={0} height="h-20 narrow:h-16" lanes={(lines ?? []).map(({ scale, top, name, color, values, base }) => ({ scale, top,
        lines: [{ label: name, color, values, faint: base && (at => (base[at] ?? 0) < 10) }] }))} />
      <BarChart row={0} follow={!!lines?.length} height="h-32 narrow:h-24" scale={proportional ? { top: 1, label: "100%" } : scale} proportional={proportional}
        values={at => series.map((item, index) => [item.color, item.values[at] ?? 0, index])}
        uncounted={at => total(at) === null} />
      <DayAxis />
    </Row>
  </ChartGroup>;
}
