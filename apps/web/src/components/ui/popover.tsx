import * as React from "react";
import { Popover as PopoverPrimitive, Slot } from "radix-ui";
import { cn } from "@/lib/utils";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { useCloseOnPhoneBack } from "@/lib/close-on-back";
import { openerChain, rememberOpener } from "@/lib/focus-return";
import { useLeaveMotion } from "@/lib/leave-motion";
import { useComposedRefs } from "radix-ui/internal";
import { steadyAnchor, type Measurable } from "@/lib/steady-anchor";
import { SurfaceScrim, useIsolatedSurface } from "./surface-scrim";

/** The face of what floats over the page, also for one that places itself instead of standing against a trigger. */
export const POPOVER_FACE = "rounded-box border border-lit-line surface-raised text-ink shadow-float";

/** What a popover opens over: the page, unless the surface it is opened in stands higher (the image viewer), where it also closes first on Esc. */
export const PopoverOver = React.createContext({ layer: "z-(--layer-popover)", escape: ESCAPE_LAYER.popup as number });

/** Where the open popover's trigger or anchor tells what it stands against (`steadyAnchor`). */
const AnchorSource = React.createContext<React.RefObject<(() => Measurable | null) | null> | null>(null);

/**
 * shadcn's Popover (Radix), styled like a dialog: a box on the
 * lighter surface with the dialog's border and the one shadow; it comes down from
 * what opened it (up, when it opens above). Used for choices, tips and small forms; on a short screen what it holds
 * scrolls inside it, as on the other surfaces.
 *
 * Popovers are always non-modal: transient menus and tips never lock `document.body`, disable body pointer events,
 * or mark the rest of the page `aria-hidden`. Esc, outside press and phone Back still dismiss them.
 *
 * Every popover is placed against one steady anchor (`steadyAnchor`): it stays where it opened when what opened it
 * changes size, and follows it only when it moves.
 */
function Popover({ open, onOpenChange, children, ...props }: Omit<React.ComponentProps<typeof PopoverPrimitive.Root>, "defaultOpen" | "modal">) {
  const [uncontrolled, setUncontrolled] = React.useState(false);
  const shown = open ?? uncontrolled;
  const change = (next: boolean) => {
    if (open === undefined) setUncontrolled(next);
    onOpenChange?.(next);
  };
  const dismiss = () => change(false);
  useEscapeLayer(shown, React.useContext(PopoverOver).escape, dismiss);
  // Open for a moment only: on a phone Back closes it along with the page's step.
  useCloseOnPhoneBack(shown, dismiss);
  useCloseOnFramePress(shown, dismiss);
  const source = React.useRef<(() => Measurable | null) | null>(null);
  const [anchor] = React.useState(() => ({ current: steadyAnchor(() => source.current?.()) }));
  // Closed, the place is forgotten: the next opening is placed against the anchor as it is then.
  React.useLayoutEffect(() => { if (!shown) anchor.current.reset(); }, [shown, anchor]);
  return <PopoverPrimitive.Root data-slot="popover" {...props} modal={false} open={shown} onOpenChange={change}>
    <PopoverPrimitive.Anchor virtualRef={anchor} />
    <AnchorSource.Provider value={source}>{children}</AnchorSource.Provider>
  </PopoverPrimitive.Root>;
}

/** A press inside a page drawn in a frame tells this document nothing but that the frame took the focus. */
function useCloseOnFramePress(shown: boolean, dismiss: () => void) {
  const latest = React.useRef(dismiss);
  React.useLayoutEffect(() => { latest.current = dismiss; });
  React.useEffect(() => {
    if (!shown) return;
    const listeners = new AbortController();
    window.addEventListener("blur", () => {
      const frame = document.activeElement;
      if (frame?.tagName === "IFRAME" && !frame.closest('[data-slot="popover-content"]')) latest.current();
    }, { signal: listeners.signal });
    return () => listeners.abort();
  }, [shown]);
}

/** Tells the popover the element (or virtual element) it stands against. */
function useAnchorSource(ref?: React.Ref<HTMLElement>) {
  const source = React.useContext(AnchorSource);
  return React.useCallback((node: HTMLElement | null) => {
    if (source) source.current = () => node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  }, [source, ref]);
}

function PopoverTrigger({ ref, ...props }: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" ref={useAnchorSource(ref)} {...props} />;
}

/** What the popover stands against when it is not its trigger: an element of the page, or a virtual one (`virtualRef`). */
function PopoverAnchor({ ref, virtualRef, asChild, ...props }: Omit<React.ComponentProps<"div">, "ref"> & {
  ref?: React.Ref<HTMLElement>; virtualRef?: React.RefObject<Measurable | null>; asChild?: boolean }) {
  const source = React.useContext(AnchorSource);
  const own = useAnchorSource(ref);
  React.useLayoutEffect(() => {
    if (!virtualRef || !source) return;
    source.current = () => virtualRef.current;
  });
  if (virtualRef) return null;
  const Comp = asChild ? Slot.Root : "div";
  return <Comp data-slot="popover-anchor" ref={own} {...props} />;
}

/**
 * What a popover's box keeps round what it holds.
 * - default: its words on the menu's line (`pane-menu`), for a note or a small form; a menu row in it reaches past them
 * - menu:    4px, for rows that pad themselves, so their ground stands 4px in from the edge
 * - groups:  none, for a menu in groups that keep the 4px themselves and are ruled off from edge to edge
 * - card:    16px, for a headed card of words and figures; 12px over a heading that holds a button, as that line is as
 *            high as the button and the title then stands as far from the top as from the side
 */
const PAD = { default: "px-pane py-3 [--menu-hang:var(--hang)]", menu: "frame-box-1 frame-lined", groups: "group-frame", card: "p-4 has-[>h2_button]:pt-3" } as const;
export type PopoverPad = keyof typeof PAD;

function PopoverContent({
  ref,
  className,
  pad = "default",
  align = "start",
  sideOffset = 4,
  scrim = false,
  onClick,
  children,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content> & {
  pad?: PopoverPad;
  /** Renders a transparent backdrop catcher so an outside press only dismisses the popover without activating elements behind it. */
  scrim?: boolean;
}) {
  const { layer } = React.useContext(PopoverOver);
  const leaving = useLeaveMotion("popover");
  // What a row of it opens gives the focus back to what opened the popover, as the popover has gone by then.
  const source = React.useContext(AnchorSource);
  const remember = React.useCallback((node: HTMLElement | null) => {
    const from = source?.current?.();
    if (from && "ownerDocument" in from) rememberOpener(node, openerChain(from as Element));
  }, [source]);
  const isolated = useIsolatedSurface(useComposedRefs(ref, leaving.ref, remember), onClick);
  // With its container named, the content mounts in the commit that opens it. Left to its default, the portal waits one
  // more render, and what a popup records as it opens (its opener, popup.tsx) is then written over by this one's.
  return (
    <>
      {scrim && (
        <PopoverPrimitive.Portal container={document.body}>
          <SurfaceScrim slot="popover-scrim" blockScroll={false} className={layer} />
        </PopoverPrimitive.Portal>
      )}
      <PopoverPrimitive.Portal container={document.body}>
        <PopoverPrimitive.Content
          data-slot="popover-content"
          align={align}
          sideOffset={sideOffset}
          collisionPadding={8}
          className={cn(
            "pane-menu w-80 max-w-[calc(100vw-16px)] max-h-(--radix-popover-content-available-height) overflow-auto overscroll-contain animate-drop data-[side=top]:animate-rise outline-none",
            layer,
            POPOVER_FACE,
            PAD[pad],
            className,
          )}
          {...props}
          {...isolated}
        >
          {leaving.departure}
          {children}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </>
  );
}

export { Popover, PopoverTrigger, PopoverAnchor, PopoverContent };
