import { useRef } from "react";
import { ResizeEdge } from "@/components/ui/resize-edge";
import { useViewStore } from "@/state/view-store";
import { draggedReaderWidth, holdReaderEdge, maxDockedReaderWidth, windowMargin } from "@/state/screen-settings";

/**
 * The window at the page's right, on a computer: one margin from the screen's edges all round (`window`), over the page
 * (the reader, readerBox; what a number of the analysis opens beside its charts, AnalysisLayers). Its width is the
 * caller's: the reader's own, or the room the page keeps beside it.
 */
export const DOCKED_WINDOW = "fixed top-(--window-top) right-(--window-right) bottom-(--window-foot) z-(--layer-reader) flex min-w-0 flex-col overflow-hidden rounded-pane border-hairline border-lit-line bg-lit shadow-float";
/**
 * The window at the page's right where the page places it (Workbench's mode): docked, as wide as the page keeps it
 * (`--window-fit`); over the page, the whole screen. The reader and what a number of the analysis opens both stand in it.
 * A phone's sheet is each one's own (TaskSheet, AnalysisLayers).
 */
export const windowBox = (mode: "docked" | "overlay") => mode === "overlay"
  ? "screen-cover fixed inset-0 z-(--layer-reader) flex flex-col overflow-hidden bg-lit"
  : `${DOCKED_WINDOW} w-(--window-fit)`;

/**
 * The edge of the window at the page's right (the reader, or what a number of the analysis opens), marked `data-window`
 * where it is drawn: docked, it stands in the gap outside the window's left side, as the coordinator's side handles
 * stand outside its frame, fixed on the screen so the window's frame does not clip it; while a diff stands beside the
 * reader it is the gap on the reader's right, toward the diff; taken to the full width, the window's own left side,
 * so the same drag can bring it back. Dragging resizes it from the width it had when taken, so taking it does not
 * move it. Both stand in one window with one width, the person's (`setReaderWidth`), so the one opened next stands as
 * the last was left. Past the docked limit the window takes the full width; a window that may go no wider than
 * `widest` for the screen's width (the reader beside a diff) stops there. A coordinator standing against the window is
 * sized by this edge with it (frame.ts, followingPanel). Arrow keys move it 24px; a double press gives the default
 * width back.
 */
// The gap is narrow: the edge reaches a little further right (more under a finger), over the window's left side or,
// beside a diff, the diff's left side: never over a scrollbar or the frame.
const REACH = "after:absolute after:inset-y-0 after:left-full after:w-1 after:content-[''] pointer-coarse:after:w-2.5";
export function WindowWidthHandle({ label, taskId = null, widest }: {
  label: string; taskId?: string | null; widest?: (viewport: number) => number;
}) {
  const full = useViewStore((state) => state.readerFull);
  const setReaderWidth = useViewStore((state) => state.setReaderWidth);
  type Width = Parameters<typeof setReaderWidth>[0];
  // The width kept is the one drawn: a window that stopped at its widest gives that back, not as far as the pointer went.
  const set = (width: Width) => {
    const most = widest?.(innerWidth);
    setReaderWidth(most !== undefined && typeof width === "number" ? Math.min(width, most) : width);
  };
  // A change by the keys or a double press is the person's too, as one held for that change alone.
  const once = (width: Width) => { holdReaderEdge(true); set(width); holdReaderEdge(false); };
  // The edge's side is the page's (data-view-beside), read as it is used: on the right, it is the window's left edge
  // mirrored, so a drag and the arrows widen the window toward where the edge goes.
  const right = () => document.querySelector("[data-view-beside]") !== null;
  // Where the window's side the edge sizes stood when the edge was taken: a drag moves that side as far as the pointer goes.
  const taken = useRef(0);
  const hold = (held: boolean, edge?: HTMLElement) => {
    const box = held && edge?.closest<HTMLElement>("[data-window]")?.getBoundingClientRect();
    if (box) taken.current = right() ? innerWidth - box.right : box.left;
    holdReaderEdge(held);
  };
  return <ResizeEdge label={label} data-window-width data-input-view={taskId ?? undefined}
    className={full ? undefined : `fixed top-(--window-top) bottom-(--window-foot) left-auto right-[calc(var(--window-fit)+var(--window-right))] w-window in-data-view-beside:right-auto in-data-view-beside:left-[calc(var(--window-fit)+var(--window-left))] ${REACH}`}
    onPointer={(moved) => set(draggedReaderWidth(taken.current + (right() ? -moved : moved), innerWidth))} onHold={hold}
    onReset={() => once(null)}
    onStep={(sign, edge) => {
      if (full) {
        if (sign > 0) once(maxDockedReaderWidth(innerWidth));
        return;
      }
      // The window owns the width; the handle can sit inside a display:contents surface.
      const next = edge.closest<HTMLElement>("[data-window]")!.offsetWidth + (right() ? sign : -sign) * 24;
      once(draggedReaderWidth(innerWidth - windowMargin("right") - next, innerWidth));
    }} />;
}
