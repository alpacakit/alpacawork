import { PendingRegion } from "@/components/ui/loadable";
import { defineLazySurface } from "@/lib/lazy-surface";
export { automationRuntimeModule } from "./runtime-lazy";

export const automationsFaceSurface = defineLazySurface(
  () => import("./AutomationsFace"),
  (mod) => mod.AutomationsFace,
  <PendingRegion pending shape="automations" />,
);

export const automationWindowSurface = defineLazySurface(
  () => import("./AutomationWindow"),
  (mod) => mod.AutomationWindow,
);

export const LazyAutomationsFace = automationsFaceSurface.Surface;
export const LazyAutomationWindow = automationWindowSurface.Surface;
