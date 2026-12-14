import { defineLazySurface } from "@/lib/lazy-surface";

export const analysisViewSurface = defineLazySurface(
  () => import("./AnalysisView"),
  (mod) => mod.AnalysisView,
);

export const LazyAnalysisView = analysisViewSurface.Surface;
