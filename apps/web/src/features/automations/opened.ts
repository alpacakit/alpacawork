import { useMemo } from "react";
import { automationViewOf } from "@/domain/viewer-target";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { useViewStore } from "@/state/view-store";
import type { OpenAutomation } from "./place";
import type { Result } from "./results";

/**
 * The automation open beside the list, whose rows are marked: on a desk its tab outlives a move to another view of the
 * list. `of`: only the one a run of which is read, where the automation itself can stand open too.
 */
export function useOpenAutomation(desk: string | null, of: "any" | "run" = "any"): OpenAutomation | null {
  const opened = useViewStore(state => state.automation);
  const { value } = useVisibleTaskTab(desk, ref =>
    (ref.kind === "automation-preview" || ref.kind === "automation") && (of === "any" || ref.run !== undefined) ? ref : undefined);
  return useMemo(() => !value ? opened : value.kind === "automation" ? { id: value.automationId, ...automationViewOf(value) } : value, [value, opened]);
}

/** Whether a row of results holds the run that is open. */
export const isResultOf = (opened: OpenAutomation | null) => ({ automationId, runs }: Result): boolean =>
  opened?.run !== undefined && opened.id === automationId && runs.some(([number]) => number === opened.run);
