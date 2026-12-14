import { defineLazySurface } from "@/lib/lazy-surface";

export const analysisViewSurface = defineLazySurface(() =>
  import("./AnalysisView").then((mod) => ({ default: mod.AnalysisView })),
);

export const LazyAnalysisView = analysisViewSurface.Surface;
