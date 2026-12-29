import { useEffect, useRef, useState, type ComponentProps, type MouseEvent, type PointerEvent, type ReactElement, type ReactNode } from "react";
import { Icon } from "./icon";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { cn } from "@/lib/utils";

type TipContent = Omit<ComponentProps<typeof PopoverContent>, "children" | "ref">;

/** The box a tip's words stand in. `Tip` opens it at a press; a tip that nothing presses for opens its own Popover round it. */
export function TipBox({ className, ...props }: ComponentProps<typeof PopoverContent>) {
  return <PopoverContent className={cn("w-auto max-w-80 px-3 py-2 text-sm", className)} {...props} />;
}

const mouse = (event: PointerEvent) => event.pointerType === "mouse";

/** Whether a tip is open and by what, and what closes it besides its popover: a turn of the wheel or a swipe outside `box`. */
export function useTip(onOpenChange?: (open: boolean) => void) {
  // How it was opened, when it is.
  const [open, setShown] = useState<false | "press" | "hover">(false);
  const told = useRef(onOpenChange);
  told.current = onOpenChange;
  const setOpen = (next: boolean, by: "press" | "hover" = "press") => { setShown(next && by); told.current?.(next); };
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    // A touch press outside closes it on its click (Radix), which a swipe never sends: the swipe closes it as it moves.
    // One inside it is its own (its words scrolled, a link in it pressed).
    const close = (event: Event) => { if (!(event.target instanceof Node && box.current?.contains(event.target))) setOpen(false); };
    for (const type of ["wheel", "touchmove"]) window.addEventListener(type, close, { passive: true });
    return () => { for (const type of ["wheel", "touchmove"]) window.removeEventListener(type, close); };
  }, [open]);
  /** For what a tip hangs on: a mouse resting on it opens it, and leaving closes it. */
  const resting = {
    onPointerEnter: (event: PointerEvent) => { if (mouse(event) && !open) setOpen(true, "hover"); },
    onPointerLeave: (event: PointerEvent) => { if (mouse(event) && open === "hover") setOpen(false); },
  };
  return { open, setOpen, box, resting };
}

/**
 * What something on the screen means, said in words in a box that a press on it opens (a row's times, an info mark).
 * While opened by a press, a transparent backdrop catcher (`SurfaceScrim`) ensures a press anywhere else only closes
 * it without activating elements behind it or locking `document.body`; Esc, Back (Popover, with the page's step, as
 * every surface open for a moment), a turn of the wheel and a swipe outside also close it. `children` is the press
 * itself (an HTML button or an SVG glyph), which the box stands against; the rest is the box's own (its place, its
 * size, its marks). With `hover`, a mouse resting on it opens it too, and leaving closes it; open so, no scrim is
 * placed and the page under it stays live, as the pointer is only passing. A press then leaves it open.
 */
export function Tip({ heading, body, children, hover = false, onOpenChange, align = "end", side = "bottom", className, ...content }: {
  /** What it is ("Elapsed", "Expected report"), over its words; none for a word that says itself. */
  heading?: string | null;
  body: ReactNode | ((close: () => void) => ReactNode);
  children: ReactElement;
  hover?: boolean;
  /** Told as it opens and closes (to read what it shows as it opens). */
  onOpenChange?: (open: boolean) => void;
} & TipContent) {
  const { open, setOpen, box, resting } = useTip(onOpenChange);
  return <Popover open={!!open} onOpenChange={next => setOpen(next)}>
    <PopoverTrigger asChild {...hover && {
      ...resting,
      onClick: (event: MouseEvent) => { if (open === "hover") event.preventDefault(); },
    }}>{children}</PopoverTrigger>
    <TipBox ref={box} scrim={open === "press"} align={align} side={side} className={className} {...content}>
      {heading && <p className="text-xs font-medium text-muted">{heading}</p>}
      {typeof body === "function" ? body(() => setOpen(false)) : body}
    </TipBox>
  </Popover>;
}

/**
 * A small mark (ⓘ) beside what it explains, opening its words as a Tip. For a finger its press reaches 44px
 * round the mark (`touch-target`), and it sits over a press its row may have under it (z-1); neither its press nor one
 * in its box is also a press on what it stands in.
 */
export function HelpTip({ label, heading, children, trigger, className, ...content }: {
  /** What the mark is named for a screen reader ("About the speed"). */
  label: string;
  /** The name it explains, over its words. */
  heading?: string;
  children: ReactNode;
  /** The mark's own attributes (its data- marks). */
  trigger?: Record<`data-${string}`, string | boolean>;
} & TipContent) {
  return <Tip heading={heading} body={children} className={cn("w-60 p-3 text-xs font-normal", className)} {...content}>
    <button type="button" aria-label={label} {...trigger} onClick={(event) => event.stopPropagation()}
      className="touch-target relative z-1 inline-flex size-4 flex-none cursor-pointer items-center justify-center rounded-full text-muted [--touch-room-y:--spacing(3.5)] pointer-coarse:[--touch-inset-start:--spacing(-4)] pointer-coarse:[--touch-inset-end:--spacing(-3)] pointer-fine:hover:bg-hover pointer-fine:hover:text-ink">
      <Icon name="info" className="size-4" /></button>
  </Tip>;
}
