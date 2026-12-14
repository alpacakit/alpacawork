import { useEffect, useRef, useState, type ComponentProps, type PointerEvent, type ReactElement, type ReactNode } from "react";
import { Icon } from "./icon";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { cn } from "@/lib/utils";

type TipContent = Omit<ComponentProps<typeof PopoverContent>, "children" | "ref">;

/**
 * What something on the screen means, said in words in a box that a press on it opens (a row's times, a help mark).
 * While opened by a press, a transparent backdrop catcher (`SurfaceScrim`) ensures a press anywhere else only closes
 * it without activating elements behind it or locking `document.body`; Esc, Back (Popover, with the page's step, as
 * every surface open for a moment), a turn of the wheel and a swipe outside also close it. `children` is the press
 * itself (an HTML button or an SVG glyph), which the box stands against; the rest is the box's own (its place, its
 * size, its marks). With `hover`, a mouse resting on it opens it too, and leaving closes it; open so, no scrim is
 * placed and the page under it stays live, as the pointer is only passing.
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
  const mouse = (event: PointerEvent) => event.pointerType === "mouse";
  return <Popover open={!!open} onOpenChange={next => setOpen(next)}>
    <PopoverTrigger asChild {...hover && {
      onPointerEnter: (event: PointerEvent) => { if (mouse(event) && !open) setOpen(true, "hover"); },
      onPointerLeave: (event: PointerEvent) => { if (mouse(event) && open === "hover") setOpen(false); },
    }}>{children}</PopoverTrigger>
    <PopoverContent ref={box} scrim={open === "press"} align={align} side={side} className={cn("w-auto max-w-72 px-3 py-2 text-sm", className)} {...content}>
      {heading && <p className="text-xs font-medium text-muted">{heading}</p>}
      {typeof body === "function" ? body(() => setOpen(false)) : body}
    </PopoverContent>
  </Popover>;
}

/**
 * A small help mark ("?") beside what it explains, opening its words as a Tip. Its press reaches a finger's width past
 * the mark (44px) and sits over a press its row may have under it (z-1); neither its press nor one in its box is also
 * a press on what it stands in.
 */
export function HelpTip({ label, children, trigger, className, ...content }: {
  /** What the mark is named for a screen reader ("About the speed"). */
  label: string;
  children: ReactNode;
  /** The mark's own attributes (its data- marks). */
  trigger?: Record<`data-${string}`, string | boolean>;
} & TipContent) {
  const stop = (event: { stopPropagation(): void }) => event.stopPropagation();
  return <Tip body={children} className={cn("w-64 p-3 text-xs font-normal", className)} onClick={stop} {...content}>
    <button type="button" aria-label={label} {...trigger} onClick={stop}
      className="relative z-1 inline-flex size-4 flex-none cursor-pointer items-center justify-center rounded-full text-muted outline-none before:absolute before:-inset-3.5 before:content-[''] pointer-fine:hover:bg-hover pointer-fine:hover:text-ink focus-visible:ring-2 focus-visible:ring-ink/40">
      <Icon name="help" className="size-3.5" /></button>
  </Tip>;
}
