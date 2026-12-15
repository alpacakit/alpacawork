import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Seg } from "@/components/ui/tabs";
import type { Bucket, StatsView } from "./contract";
import { format, share, unitOf } from "./format";
import { useChoices } from "./parts";
import { BarChart, binsKey, ChartGroup, DayAxis, Parts, Row, RowName, useScale, type Overlay, type RowSay } from "./rows";
import { statsVerdictShare, type StatsTrendScope } from "./stats-state";

type Days = { from: string; to: string };

/**
 * Ratio trend over OK/NG verdict volume, built on the same `ChartGroup` + `BarChart` + `DayAxis` components and
 * day/week/month bucket selector as Tasks and AI Usage. Text shares follow the single `< 5` rule (`statsVerdictShare`)
 * while low-sample bins plot hollow dots on the trend line.
 */
export function StatsTrend({
  itemTrend,
  allTrend,
  itemLabel,
  scope,
  onScopeChange,
  days,
  today,
  itemFirstDay,
  allFirstDay,
  hasItem,
}: {
  itemTrend: StatsView["trend"];
  allTrend: StatsView["trend"];
  itemLabel: string | null;
  scope: StatsTrendScope;
  onScopeChange: (scope: StatsTrendScope) => void;
  days: Days;
  today: string;
  itemFirstDay: string | null;
  allFirstDay: string | null;
  hasItem: boolean;
}) {
  const { t } = useTranslation("analysis");
  const choice = useChoices(state => state.bucket);
  const effectiveScope: StatsTrendScope = hasItem ? scope : "all";
  const activeTrend = effectiveScope === "item" ? itemTrend : allTrend;
  const firstDay = effectiveScope === "item" ? itemFirstDay : allFirstDay;

  // A previous answer can stay visible while the new selection is loading.
  const bucket = activeTrend?.bucket ?? choice;
  const bins = useMemo(() => activeTrend?.points.map(point => {
    const total = point.ok + point.ng;
    const lowSample = total > 0 && statsVerdictShare(point.ok, point.ng) === null;
    return { ...point, total, lowSample };
  }) ?? [], [activeTrend]);
  const totals = useMemo(() => {
    let ok = 0;
    let ng = 0;
    let activeBins = 0;
    for (const bin of bins) {
      ok += bin.ok;
      ng += bin.ng;
      if (bin.total > 0) activeBins++;
    }
    return {
      ok,
      ng,
      total: ok + ng,
      activeBins,
      ngShare: statsVerdictShare(ok, ng),
    };
  }, [bins]);

  const maxTotal = useMemo(() => Math.max(0, ...bins.map(bin => bin.total)), [bins]);
  const scale = useScale(maxTotal, 1, unitOf("times"), true);
  const uncounted = firstDay ? (at: number) => bins[at]!.to < firstDay : undefined;
  const firstAt = firstDay ? bins.findIndex(bin => bin.from <= firstDay && firstDay <= bin.to) : -1;
  const strong = firstAt > 0 && firstDay ? { at: firstAt, day: firstDay } : null;

  const overlay: Overlay = useMemo(() => ({
    values: bins.map(bin => bin.ngShare),
    top: 1,
    label: "100%",
    color: "var(--wasted-trend)",
    faint: (at) => bins[at]?.lowSample ?? false,
  }), [bins]);

  const rows: RowSay[] = useMemo(() => [{
    name: t("stats.trend.verdicts"),
    total: (at) => format("times", bins[at]?.total ?? 0),
    parts: (at) => {
      const bin = bins[at];
      if (!bin) return [];
      return [
        { color: "bg-done", name: t("stats.ok"), value: format("times", bin.ok) },
        { color: "bg-reworked", name: t("stats.ng"), value: format("times", bin.ng) },
      ];
    },
    line: {
      name: t("stats.trend.ngRate"),
      color: "var(--wasted-trend)",
      value: (at) => {
        const bin = bins[at];
        if (!bin || bin.lowSample || bin.ngShare === null) return "—";
        return share(bin.ngShare);
      },
      base: (at) => {
        const bin = bins[at];
        if (!bin || bin.total === 0) return t("stats.trend.noVerdictsBin");
        if (bin.lowSample || bin.ngShare === null) return t("stats.trend.fewBase", { count: bin.total });
        return t("stats.trend.verdictBase", { count: bin.total });
      },
    },
  }], [bins, t]);

  const scopeTitle = effectiveScope === "item" && itemLabel ? itemLabel : t("stats.trend.scopeAll");
  const activeBinsText = bucket === "day"
    ? t("stats.trend.activeDays", { count: totals.activeBins })
    : bucket === "week"
      ? t("stats.trend.activeWeeks", { count: totals.activeBins })
      : t("stats.trend.activeMonths", { count: totals.activeBins });

  return (
    <section aria-labelledby="stats-trend-heading" className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 id="stats-trend-heading" className="m-0 text-sm font-semibold text-ink">
            {t("stats.trend.title")}
          </h3>
          <p className="m-0 truncate text-xs text-soft">
            {t(`stats.trend.subtitle.${bucket}`, { target: scopeTitle })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {hasItem && (
            <Seg
              label={t("stats.trend.scopeLabel")}
              value={effectiveScope}
              onChange={(value) => onScopeChange(value as StatsTrendScope)}
              items={[
                ["item", t("stats.trend.scopeItem")],
                ["all", t("stats.trend.scopeAll")],
              ]}
            />
          )}
          <Seg
            label={t("bucket.label")}
            value={choice}
            onChange={(next) => useChoices.getState().choose({ bucket: next as Bucket })}
            items={[
              ["day", t("bucket.day")],
              ["week", t("bucket.week")],
              ["month", t("bucket.month")],
            ]}
          />
        </div>
      </div>

      {totals.total === 0 ? (
        <div className="rounded-md border border-rule bg-well px-3.5 py-4 text-xs text-soft">
          {t("stats.trend.empty")}
        </div>
      ) : (
        <ChartGroup
          bins={bins}
          span={days}
          today={today}
          bucket={bucket}
          rows={rows}
          open={() => {}}
        >
          <Row
            row={0}
            className="stats-trend-row border-t border-rule pt-4 pb-3 narrow:py-3"
            left={
              <div>
                <RowName>{t("stats.trend.verdicts")}</RowName>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <b className="text-heading font-semibold text-ink tabular-nums">
                    {format("times", totals.total)}
                  </b>
                  {totals.ngShare !== null && (
                    <span className="text-xs text-muted tabular-nums">
                      {t("stats.trend.ngRateShort", { value: share(totals.ngShare) })}
                    </span>
                  )}
                </div>
                <Parts
                  items={[
                    { color: "bg-done", name: t("stats.ok"), value: <b className="font-semibold text-ink tabular-nums">{format("times", totals.ok)}</b> },
                    { color: "bg-reworked", name: t("stats.ng"), value: <b className="font-semibold text-ink tabular-nums">{format("times", totals.ng)}</b> },
                  ]}
                  line={{
                    name: t("stats.trend.ngRate"),
                    color: "var(--wasted-trend)",
                    value: <b className="font-semibold text-ink tabular-nums">
                      {totals.ngShare !== null ? share(totals.ngShare) : "—"}
                    </b>,
                    base: totals.ngShare === null ? t("stats.fewVerdictsNoRate") : activeBinsText,
                  }}
                />
              </div>
            }
          >
            <BarChart
              key={`${effectiveScope}:${bucket}:${binsKey(bins)}`}
              row={0}
              height="h-28 narrow:h-24"
              scale={scale}
              values={(at) => {
                const bin = bins[at];
                if (!bin) return [];
                return [
                  ["bg-done", bin.ok, 0],
                  ["bg-reworked", bin.ng, 1],
                ];
              }}
              overlay={overlay}
              uncounted={uncounted}
              grow
            />
            <DayAxis strong={strong} />
          </Row>
        </ChartGroup>
      )}
      {totals.total > 0 && (
        <p className="mt-1 m-0 text-xs text-soft">
          {t("stats.trend.hollowNote")}
        </p>
      )}
    </section>
  );
}
