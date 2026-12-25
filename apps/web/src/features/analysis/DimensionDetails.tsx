import { useTranslation } from "react-i18next";
import type { InfiniteData } from "@tanstack/react-query";
import { analysisTokenTotal, isAnalysisTallyBy } from "@alpacawork/contract/analysis";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { Seg } from "@/components/ui/tabs";
import { AnalysisTable, type AnalysisTableRow } from "./AnalysisTable";
import type { TasksBreakdownView, UsageBreakdownView } from "./contract";
import { useTasksBreakdown, useUsageBreakdown } from "./data";
import { PageTail } from "./DetailRows";
import type { AnalysisDetailProps } from "./DetailFigures";
import { useKept } from "./kept";
import { InfoCard } from "./OverviewParts";
import { decimalText, duration, format, share, type Kind } from "./format";
import { DIMENSION_BYS, TASK_GROUPS, type DimensionBy, type ListSet, type ListValue } from "./place";
import { ReadPart, rowName, useReadSet } from "./parts";

type TaskAxis = typeof TASK_GROUPS[number];

export function DimensionDetails(props: AnalysisDetailProps) {
  const { t } = useTranslation("analysis");
  const [subject, setSubject] = useKept<"tasks" | "usage">("dimensions", "tasks");
  return <div className="space-y-3">
    <div className="flex items-center gap-1.5"><Seg track label={t("details.dimensions")} value={subject} onChange={setSubject}
      items={[["tasks", t("details.taskDimensions")], ["usage", t("details.usageDimensions")]]} />
      <InfoCard name={t(`details.${subject}Dimensions`)}><p>{t(`details.${subject}DimensionsBasis`)}</p></InfoCard></div>
    {subject === "tasks" ? <TaskDimensions {...props} /> : <UsageDimensions {...props} />}
  </div>;
}

function TaskDimensions({ project, span, openList }: AnalysisDetailProps) {
  const { t } = useTranslation("analysis");
  const [axis, setAxis] = useKept<TaskAxis>("taskAxis", "project");
  const read = useTasksBreakdown(project, span, "day", axis);
  const set = useReadSet("task-dimensions", [read]);
  const axisName = (key: TaskAxis) => t(key === "project" ? "details.project" : `usage.by.${key}`);
  return <>
    <Seg label={t("overview.row.dimensions")} value={axis} onChange={setAxis}
      items={TASK_GROUPS.map(key => [key, axisName(key)])} />
    <ReadPart set={set} skeleton={<RegionSkeleton shape="analysisRows" />}>
      {([data]) => {
        const view = data as InfiniteData<TasksBreakdownView>;
        const { breakdown: { by }, head } = view.pages[0]!;
        const rows = view.pages.flatMap(page => page.breakdown.rows);
        return <DetailTable key={by} title={t("details.taskDimensions")} heading={axisName(by)}
          columns={[t("tasks.finished"), t("tasks.accepted"), t("tasks.passed"), t("details.correctionFreeRate"),
            t("details.leadMedian"), t("details.reviewsPerAccepted")]}
          read={read} total={view.pages[0]!.breakdown.total}
          rows={rows.map(row => {
            const show = (set: ListSet, value: ListValue | null) => () => openList({ set, value, group: by, member: row.key, days: head.period });
            return { key: row.key, label: row.noOwnerRun ? t("tasks.noAgent") : row.label,
              name: rowName(row, t("tasks.noAgent"), by === "agent"), cells: [
                { text: format("plain", row.finished), open: row.finished ? show("finished", null) : undefined },
                { text: format("plain", row.accepted), open: row.accepted ? show("accepted", null) : undefined },
                { text: format("plain", row.passed), open: row.passed ? show("passed", null) : undefined },
                { text: share(row.share) },
                { text: row.leadMedianMs === null ? "—" : duration(row.leadMedianMs),
                  open: row.leadMedianMs === null ? undefined : show("accepted", "lead") },
                { text: row.submitsPerAccepted === null ? "—" : decimalText(row.submitsPerAccepted, 2),
                  open: row.submitsPerAccepted === null ? undefined : show("accepted", "submits") },
              ] };
          })} />;
      }}
    </ReadPart>
  </>;
}

const tokenColumns = ["tokens", "output", "input", "cache"] as const;

function UsageDimensions({ project, span, openList }: AnalysisDetailProps) {
  const { t } = useTranslation("analysis");
  const [axis, setAxis] = useKept<DimensionBy>("usageAxis", "model");
  const read = useUsageBreakdown(project, span, null, axis);
  const set = useReadSet("usage-dimensions", [read]);
  return <>
    <Seg label={t("overview.row.dimensions")} value={axis} onChange={setAxis}
      items={DIMENSION_BYS.map(key => [key, t(`usage.by.${key}`)])} />
    <ReadPart set={set} skeleton={<RegionSkeleton shape="analysisRows" />}>
      {([data]) => {
        const view = data as InfiniteData<UsageBreakdownView>;
        const { breakdown: { by, since }, head } = view.pages[0]!;
        const rows = view.pages.flatMap(page => page.breakdown.rows);
        const counted = isAnalysisTallyBy(by);
        if (counted && (since === null || head.period.to < since)) return <p className="text-sm text-muted">{t("usage.none")}</p>;
        return <DetailTable key={by} title={t("details.usageDimensions")} heading={t(`usage.by.${by}`)}
          columns={[...(counted ? [t(by === "skill" ? "usage.skillUses" : "usage.calls")] : []),
            t("usage.launches"), t("usage.runMs"), ...tokenColumns.map(key => t(`usage.${key}`)),
            ...(counted ? [] : [t("usage.newConversations")]), t("usage.tasks")]}
          read={read} total={view.pages[0]!.breakdown.total}
          rows={rows.map(row => {
            const show = (value: ListValue | null) => () => openList({
              set: "used", value, group: by as DimensionBy, member: row.key, days: head.period,
            });
            const cell = (value: ListValue | null, amount: number, kind: Kind) => ({
              text: kind === "hours" ? duration(amount) : format(kind, amount),
              open: amount ? show(value) : undefined,
            });
            const label = row.effort === null && by === "effort" ? t("usage.effortNone") : row.label;
            const { counts } = row;
            return { key: row.key, label, name: label !== row.label ? label : rowName(row, t("tasks.noAgent"), by === "agent"), cells: [
              ...(counted ? [cell("calls", row.calls ?? 0, "plain")] : []),
              cell("launches", counts.launches, "plain"), cell("runMs", counts.runMs, "hours"),
              ...tokenColumns.map(key => cell(key, key === "tokens" ? analysisTokenTotal(counts.tokens) : counts.tokens[key], "tokens")),
              ...(counted ? [] : [cell("newConversations", counts.newConversations, "plain")]), cell(null, counts.tasks, "plain"),
            ] };
          })} />;
      }}
    </ReadPart>
  </>;
}

type DetailRead = Parameters<typeof PageTail>[0]["query"];

function DetailTable({ title, heading, columns, rows, total, read }: {
  title: string; heading: string; columns: string[]; rows: AnalysisTableRow[]; total: number; read: DetailRead;
}) {
  const { t } = useTranslation("analysis");
  if (!rows.length) return <p className="text-sm text-muted">{t("overview.empty")}</p>;
  return <>
    <AnalysisTable title={title} heading={heading} columns={columns} rows={rows} />
    <PageTail query={read} total={total} shown={rows.length} />
  </>;
}
