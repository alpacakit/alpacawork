import { useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Caret, DisclosureSummary } from "@/components/ui/caret";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { defineLazySurface } from "@/lib/lazy-surface";
import type { AnalysisDetailProps } from "./DetailFigures";

const tasks = () => import("./TaskHistoryDetails");
const usage = () => import("./UsageHistoryDetails");
const fallback = <RegionSkeleton shape="analysisSection" />;
const details = {
  taskHistory: defineLazySurface(tasks, mod => mod.TaskHistoryDetails, fallback).Surface,
  pullRequests: defineLazySurface(tasks, mod => mod.PullRequestDetails, fallback).Surface,
  waitingHistory: defineLazySurface(tasks, mod => mod.WaitingHistoryDetails, fallback).Surface,
  usageHistory: defineLazySurface(usage, mod => mod.UsageHistoryDetails, fallback).Surface,
  dimensions: defineLazySurface(() => import("./DimensionDetails"), mod => mod.DimensionDetails, fallback).Surface,
} satisfies Record<string, ComponentType<AnalysisDetailProps>>;

export function AnalysisDisclosure({ name, ...props }: AnalysisDetailProps & { name: keyof typeof details }) {
  const { t } = useTranslation("analysis");
  const [open, setOpen] = useState(false);
  const Detail = details[name];
  return <details className="group mb-4 px-1" data-analysis-extra={name}
    onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary className="gap-1.5 rounded-sm py-1 text-sm text-soft hover:text-ink">
      <Caret className="group-open:rotate-90" />{t(`details.${name}`)}
    </DisclosureSummary>
    {open && <div className="min-w-0 pt-3"><Detail {...props} /></div>}
  </details>;
}
