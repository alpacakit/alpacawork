import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { CostUsageView } from "./contract";
import type { AnalysisDetailProps } from "./DetailFigures";
import { addDays, format, shareOf } from "./format";
import { useKept } from "./kept";
import { Aside, BlockTitle, colors } from "./OverviewParts";
import { OpenMark, PRESS_ROW } from "./parts";
import { BarChart, ChartGroup, DayAxis, Row, Total, useScale, type Bin, type RowSay } from "./rows";
import { cn } from "@/lib/utils";
import { tokenStep } from "@/domain/tokens";

const SHOWN = 8;

/** Each model on a line of its own: the tokens it used each day, all on one scale, and what a task it worked on took of it. */
export function ModelTokens({ view: { head, tokens }, openList }: { view: CostUsageView; openList: AnalysisDetailProps["openList"] }) {
  const { t } = useTranslation("analysis");
  const [all, setAll] = useKept("allModelTokens", false);
  const shown = all ? tokens.models : tokens.models.slice(0, SHOWN), more = tokens.models.length - SHOWN;
  const bins = (tokens.models[0]?.daily ?? []).map((_, at): Bin => { const day = addDays(head.period.from, at); return { from: day, to: day, complete: day < head.today }; });
  const peak = Math.max(...tokens.models.flatMap(({ daily }) => daily), 0), step = tokenStep(peak);
  const scale = useScale(peak, step?.at ?? 1, step?.unit ?? "", !step);
  const perTask = ({ total, tasks }: typeof shown[number]) => total / tasks, most = Math.max(...tokens.models.map(perTask), 0);
  const listOf = (model: string) => ({ set: "used" as const, value: "tokens" as const, group: null, member: null, filter: { model, effort: null } });
  const rows = shown.map(({ model, daily }): RowSay => ({ name: model, total: at => format("tokens", daily[at]!),
    list: (bin, at) => daily[at] ? { ...listOf(model), from: bin.from, to: bin.to } : null }));
  return <div className="border-t border-line pt-6 narrow:pt-5">
    <BlockTitle name="modelTokens" />
    {!shown.length ? <p className="pb-6 text-sm text-muted">{t("empty.period")}</p> : <>
      <p className="mb-3 text-sm text-muted">{t("compare.total")} <b className="font-medium text-ink tabular-nums">{format("tokens", tokens.total)}</b></p>
      <ChartGroup apart bins={bins} span={head.period} today={head.today} bucket="day" rows={rows}
        open={entry => { if (!("drill" in entry)) { const { from, to, set, value, filter } = entry; openList({ set, value, group: null, member: null, filter, days: { from, to } }); } }}>
        {shown.map((item, row) => <Row key={item.model} row={row} className="py-3 narrow:py-3" left={<>
          <h4 className="text-base font-medium [overflow-wrap:anywhere] text-ink">{item.model}</h4>
          <div className="flex items-baseline gap-2"><Total written={format("tokens", item.total)} /><Aside>{shareOf(item.total, tokens.total)}</Aside></div>
        </>}>
          <div className="grid grid-cols-1 gap-x-6 gap-y-1 @min-pane-sm/analysis:grid-cols-[minmax(0,1fr)_minmax(8rem,24%)]">
            <div className="min-w-0"><BarChart row={row} height="h-14" scale={{ top: scale.top, label: row ? "" : scale.label }} values={at => [[colors.total, item.daily[at]!]]} />
              {row === shown.length - 1 && <DayAxis />}</div>
            <button type="button" onClick={() => openList(listOf(item.model))} className={cn("self-center py-1 text-start text-sm", PRESS_ROW)}>
              <span className="flex flex-wrap items-baseline justify-between gap-x-2"><span className="text-xs text-soft @min-pane-sm/analysis:basis-full">{t("trend.perTaskAverage")}</span>
                <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap"><b className="font-medium text-ink tabular-nums">{format("tokens", perTask(item))}</b><Aside>{format("tasks", item.tasks)}</Aside><OpenMark /></span></span>
              <span className="mt-1 block h-1.5"><i style={{ width: `${perTask(item) / most * 100}%` }} className={cn("block h-full rounded-e-mark", colors.total)} /></span>
            </button>
          </div>
        </Row>)}
      </ChartGroup>
      {more > 0 && <Button type="button" variant="quiet" size="small" aria-expanded={all} onClick={() => setAll(!all)} className="-ms-2 mb-4">
        {all ? t("trend.fewerModels") : t("trend.moreModels", { count: more })}</Button>}
    </>}
  </div>;
}
