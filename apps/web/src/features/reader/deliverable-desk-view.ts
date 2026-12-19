import { useContext, useLayoutEffect } from "react";
import { create } from "zustand";
import { deliverableAddress, deliverableViewOf, type DeliverableView } from "@/domain/viewer-target";
import { activateDeskTab, DeskTabsContext, useVisibleTaskTab } from "../inbox/desk-tabs";
import type { useDeliverableFrameState } from "./deliverable-data";

type Frame = Pick<ReturnType<typeof useDeliverableFrameState>, "read" | "current" | "taskId" | "mode" | "base">;
const usePresentedViews = create<Record<string, string>>(() => ({}));

/**
 * The tab address is its opening intent. The mounted stage owns the view after
 * its version, comparison or part controls have been used.
 */
export function useDeliverableDeskView(
  id: string,
  frame: Frame,
  view: DeliverableView,
  surface: "tab" | "reference" | null,
) {
  const desk = useContext(DeskTabsContext);
  const key = desk && surface ? `${desk}/${id}` : null;
  const mode = view.mode ?? frame.mode;
  const address = frame.read.data && frame.current
    ? deliverableAddress(id, {
        ...view,
        version: frame.current.number,
        mode,
        against: view.against ?? (mode === "compare" ? frame.base ?? undefined : undefined),
      })
    : undefined;

  useLayoutEffect(() => {
    if (!key || !address || surface !== "tab") return;
    usePresentedViews.setState({ [key]: address });
    return () => usePresentedViews.setState(state => {
      const next = { ...state };
      delete next[key];
      return next;
    }, true);
  }, [key, address, surface]);

  const presented = usePresentedViews(state => key && surface === "reference" ? state[key] : undefined);
  const { entry, desk: activeDesk } = useVisibleTaskTab(presented && address === presented ? frame.taskId : undefined,
    ref => ref.kind === "deliverable" && ref.deliverableId === id ? true : undefined);
  if (!activeDesk || entry?.ref.kind !== "deliverable") return undefined;
  const ref = { ...entry.ref, ...deliverableViewOf(view), version: frame.current?.number };
  return () => activateDeskTab(activeDesk, { ...entry, ref });
}
