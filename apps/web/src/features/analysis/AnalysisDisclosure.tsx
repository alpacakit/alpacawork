import { useEffect, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { defineLazySurface } from "@/lib/lazy-surface";
import type { AnalysisDetailProps } from "./DetailFigures";
import { KeptDisclosure } from "./kept";
import { AnalysisReadVisibility, useChosenPlace } from "./live";

const tasks = () => import("./TaskHistoryDetails");
const trend = () => import("./TrendDetails");
const fallback = <RegionSkeleton shape="analysisSection" />;
const details = {
  taskHistory: defineLazySurface(tasks, mod => mod.TaskHistoryDetails, fallback).Surface,
  waitingHistory: defineLazySurface(tasks, mod => mod.WaitingHistoryDetails, fallback).Surface,
  sendBacks: defineLazySurface(trend, mod => mod.SendBackDetails, fallback).Surface,
  revisions: defineLazySurface(trend, mod => mod.RevisionDetails, fallback).Surface,
  turns: defineLazySurface(trend, mod => mod.TurnDetails, fallback).Surface,
  breakdown: defineLazySurface(trend, mod => mod.BreakdownDetails, fallback).Surface,
} satisfies Record<string, ComponentType<AnalysisDetailProps>>;

export function AnalysisDisclosure({ name, ...opens }: Pick<AnalysisDetailProps, "open" | "openList"> & { name: keyof typeof details }) {
  const { t } = useTranslation("analysis");
  const place = useChosenPlace();
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const supported = typeof IntersectionObserver !== "undefined";
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!supported || !body) return;
    const observer = new IntersectionObserver(entries => {
      setVisible(entries.at(-1)?.isIntersecting ?? false);
    });
    observer.observe(body);
    // Released with the body: opened again, it waits to be seen again.
    return () => { observer.disconnect(); setVisible(false); };
  }, [supported, body]);
  const Detail = details[name];
  return <KeptDisclosure name={name} data-analysis-extra={name} swap="" summary={t(`details.${name}`)}>
    <div ref={setBody}>
      <AnalysisReadVisibility value={!supported || visible}><Detail {...place} {...opens} /></AnalysisReadVisibility>
    </div>
  </KeptDisclosure>;
}
