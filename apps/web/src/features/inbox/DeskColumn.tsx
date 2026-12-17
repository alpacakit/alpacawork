import { useRef, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ResizeEdge } from "@/components/ui/resize-edge";
import { MIN_SLOT_HEIGHT } from "./desk-layout";
import { keepSplit } from "./desk-tabs";
import type { Column, Slot } from "./tab-kinds";

const splitRatio = "--desk-split-ratio";

export function DeskColumn({ column, slots, ratio, paint, pin }: {
  column: Column; slots: Slot[]; ratio: number | null; paint: (at: Slot, pin?: ReactNode) => ReactNode; pin?: ReactNode;
}) {
  const divided = slots.length === 2;
  const style = divided ? { [splitRatio]: ratio ?? 0.5 } as CSSProperties : undefined;
  return <div data-desk-column={column} data-desk-divided={divided || undefined} style={style}>
    {slots.map((at, index) => <div key={at} data-desk-row>
      {divided && index === 1 && <SplitEdge column={column} />}
      {paint(at, index === 0 ? pin : undefined)}
    </div>)}
  </div>;
}

function SplitEdge({ column }: { column: Column }) {
  const { t } = useTranslation("ui");
  const hold = useRef<{ column: HTMLElement; height: number; start: number; current: number } | null>(null);
  const measure = (edge: HTMLElement) => {
    const pane = edge.closest<HTMLElement>("[data-desk-column]");
    const upper = pane?.firstElementChild;
    if (!pane || !upper) return null;
    const height = pane.clientHeight - (parseFloat(getComputedStyle(pane).rowGap) || 0);
    const start = upper.getBoundingClientRect().height;
    return { column: pane, height, start, current: start };
  };
  const draw = (drag: NonNullable<typeof hold.current>, distance: number) => {
    const least = Math.min(MIN_SLOT_HEIGHT, drag.height / 2);
    drag.current = Math.max(least, Math.min(drag.height - least, drag.start + distance));
    drag.column.style.setProperty(splitRatio, String(drag.current / drag.height));
  };
  const save = (drag: NonNullable<typeof hold.current>) => {
    if (drag.height > 0 && drag.current !== drag.start) keepSplit(column, drag.current / drag.height);
  };

  return <ResizeEdge data-desk-split-edge={column} orientation="horizontal" label={t("inbox.tabs.resizeSplit")}
    onHold={(held, edge) => {
      if (held && edge) {
        hold.current = measure(edge);
        return;
      }
      const drag = hold.current;
      hold.current = null;
      if (drag?.column.isConnected) save(drag);
    }}
    onPointer={(distance) => { if (hold.current?.height) draw(hold.current, distance); }}
    onStep={(step, edge) => {
      const drag = measure(edge);
      if (!drag?.height) return;
      draw(drag, step * 16);
      save(drag);
    }}
    onReset={() => keepSplit(column, 0.5)} />;
}
