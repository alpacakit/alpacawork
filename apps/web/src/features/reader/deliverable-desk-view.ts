import { useContext, useLayoutEffect } from "react";
import { create } from "zustand";
import { deliverableAddress, type DeliverableView } from "@/domain/viewer-target";
import { activateDeskTab, DeskTabsContext, useVisibleTaskTab } from "../inbox/desk-tabs";
import type { useDeliverableFrameState } from "./deliverable-data";

type Frame = Pick<ReturnType<typeof useDeliverableFrameState>, "read" | "current" | "taskId" | "mode" | "base">;
const usePresentedViews = create<Record<string, { address: string }>>(() => ({}));

/**
 * Match a reference against what the selected tab has actually loaded.
 * The desk owns the requested view, which can still be loading.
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
    const presented = { address };
    usePresentedViews.setState({ [key]: presented });
    return () => usePresentedViews.setState(state => {
      // A tab moved to another pane is drawn there before it leaves this one.
      if (state[key] !== presented) return state;
      const next = { ...state };
      delete next[key];
      return next;
    }, true);
  }, [key, address, surface]);

  const presented = usePresentedViews(state => key && surface === "reference" ? state[key]?.address : undefined);
  const { entry, desk: activeDesk } = useVisibleTaskTab(presented && address === presented ? frame.taskId : undefined,
    ref => ref.kind === "deliverable" && ref.deliverableId === id ? true : undefined);
  if (!activeDesk || !entry) return undefined;
  return () => activateDeskTab(activeDesk, entry);
}
