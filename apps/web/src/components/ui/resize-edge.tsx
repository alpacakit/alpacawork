import { useEffect, useRef, useState, type HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/** An edge's handle, the reader's here and the coordinator's (frame-hand.tsx): quiet, shown while its band (`group/edge`) is pointed at. */
export const EDGE_HANDLE = "bg-muted/45 opacity-0 transition-opacity duration-100 group-hover/edge:opacity-100";
/** That handle along a side: a short, thin bar. */
export const SIDE_BAR = "h-14 max-h-full w-[3px] rounded-full";

/**
 * The edge a window is resized by (the reader's left edge): a drag reports how far the pointer has gone across since it
 * took the edge (`onPointer`, with the edge), an arrow key steps it (`onStep` gets -1 or 1: left or right, and the edge),
 * a double press gives the default size back. Its handle is the coordinator's side handle (frame-hand.tsx): a short,
 * thin, quiet bar in the middle of the band, shown while the band is pointed at, focused or held.
 */
export function ResizeEdge({ label, onPointer, onStep, onReset, onHold, className, ...props }: {
  label: string; onPointer: (moved: number, edge: HTMLElement) => void; onStep: (sign: -1 | 1, edge: HTMLElement) => void; onReset: () => void;
  /** The edge is taken by a pointer (true) and let go (false). */
  onHold?: (held: boolean, edge?: HTMLElement) => void; className?: string;
} & Omit<HTMLAttributes<HTMLDivElement>, "onKeyDown" | "onPointerDown" | "onPointerMove" | "onDoubleClick" | "onLostPointerCapture">) {
  const keys = ["ArrowLeft", "ArrowRight"];
  // Held and then gone (the window closed or became a sheet under the pointer), the edge is let go as well.
  const held = useRef(false), hold = useRef(onHold), from = useRef(0);
  const [shown, setShown] = useState(false);
  hold.current = onHold;
  const take = (next: boolean, edge?: HTMLElement) => { if (held.current === next) return; held.current = next; setShown(next); hold.current?.(next, edge); };
  useEffect(() => () => take(false), []);
  return <div role="separator" aria-orientation="vertical" aria-label={label} tabIndex={0} data-held={shown || undefined} {...props}
    onPointerDown={(event) => { from.current = event.clientX; event.currentTarget.setPointerCapture(event.pointerId); take(true, event.currentTarget); }}
    onLostPointerCapture={() => take(false)}
    onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) onPointer(event.clientX - from.current, event.currentTarget); }}
    onDoubleClick={onReset}
    onKeyDown={(event) => {
      const at = keys.indexOf(event.key);
      if (at < 0) return;
      event.preventDefault();
      onStep(at === 0 ? -1 : 1, event.currentTarget);
    }}
    className={cn("group/edge absolute z-30 flex touch-pinch-zoom items-center justify-center outline-none",
      "inset-y-0 left-0 w-3 cursor-ew-resize", className)}>
    <span className={cn(SIDE_BAR, EDGE_HANDLE, "group-focus-visible/edge:bg-ink group-focus-visible/edge:opacity-100 group-data-held/edge:opacity-100")} />
  </div>;
}
