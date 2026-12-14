import { PendingRegion } from "@/components/ui/loadable";
import { defineLazySurface } from "@/lib/lazy-surface";

export const automationsFaceSurface = defineLazySurface(
  () => import("./AutomationsFace").then((mod) => ({ default: mod.AutomationsFace })),
  <PendingRegion pending shape="automations" />,
);

export const automationWindowSurface = defineLazySurface(() =>
  import("./AutomationWindow").then((mod) => ({ default: mod.AutomationWindow })),
);

export const LazyAutomationsFace = automationsFaceSurface.Surface;
export const LazyAutomationWindow = automationWindowSurface.Surface;
