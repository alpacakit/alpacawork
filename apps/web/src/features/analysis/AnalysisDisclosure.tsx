import { useEffect, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Caret, DisclosureSummary } from "@/components/ui/caret";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { defineLazySurface } from "@/lib/lazy-surface";
import type { AnalysisDetailProps } from "./DetailFigures";
import { AnalysisReadVisibility } from "./live";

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
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const supported = typeof IntersectionObserver !== "undefined";
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!supported || !body) return;
    const observer = new IntersectionObserver(entries => {
      setVisible(entries.at(-1)?.isIntersecting ?? false);
    });
    observer.observe(body);
    return () => observer.disconnect();
  }, [supported, body]);
  const Detail = details[name];
  return <details className="group mb-4 px-1" data-analysis-extra={name}
    onToggle={event => {
      const next = event.currentTarget.open;
      if (!next) setVisible(false);
      setOpen(next);
    }}>
    <DisclosureSummary className="gap-1.5 rounded-sm py-1 text-sm text-soft hover:text-ink">
      <Caret className="group-open:rotate-90" />{t(`details.${name}`)}
    </DisclosureSummary>
    {open && <div ref={setBody} className="min-w-0 pt-3">
      <AnalysisReadVisibility value={!supported || visible}><Detail {...props} /></AnalysisReadVisibility>
    </div>}
  </details>;
}
