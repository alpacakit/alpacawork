import { defineLazySurface } from "@/lib/lazy-surface";
export { analysisCodecsModule } from "./codecs-lazy";

export const analysisViewSurface = defineLazySurface(
  () => import("./AnalysisView"),
  (mod) => mod.AnalysisView,
);

export const LazyAnalysisView = analysisViewSurface.Surface;
