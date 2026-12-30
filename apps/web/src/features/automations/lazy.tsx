import { PendingRegion } from "@/components/ui/loadable";
import { defineLazySurface } from "@/lib/lazy-surface";

export const automationsFaceSurface = defineLazySurface(
  () => import("./AutomationsFace"),
  (mod) => mod.AutomationsFace,
  <PendingRegion pending shape="automations" />,
);

export const automationWindowSurface = defineLazySurface(
  () => import("./AutomationWindow"),
  (mod) => mod.AutomationWindow,
);

export const taskAutomationsSurface = defineLazySurface(
  () => import("./TaskAutomationsTab"),
  (mod) => mod.TaskAutomationsTab,
  <PendingRegion pending shape="rows" />,
);

export const automationListSurface = defineLazySurface(
  () => import("./AutomationListTab"),
  (mod) => mod.AutomationListTab,
  <PendingRegion pending shape="automations" />,
);

export const taskCalendarSurface = defineLazySurface(
  () => import("./TaskCalendarTab"),
  (mod) => mod.TaskCalendarTab,
  <PendingRegion pending shape="rows" />,
);

export const passCompareSurface = defineLazySurface(
  () => import("./PassCompare"),
  (mod) => mod.PassCompare,
  <PendingRegion pending shape="rows" />,
);

export const LazyPassCompare = passCompareSurface.Surface;
export const LazyAutomationsFace = automationsFaceSurface.Surface;
export const LazyAutomationWindow = automationWindowSurface.Surface;
