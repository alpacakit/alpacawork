import * as React from "react";
import { createPortal } from "react-dom";
import { giveFocusBackLater, openerChain, rememberOpener } from "@/lib/focus-return";
import { useNarrow } from "@/state/view-store";
import { useSurfaceDocument } from "@/lib/surface";
import { ModalSheet, SHEET_HEADING } from "./modal-sheet";
import { Popover, PopoverAnchor, PopoverContent, type PopoverPad } from "./popover";

/**
 * A small surface beside the element that opened it. Wide, it is a popover
 * anchored to `anchorRef`; narrow (touch), the same content comes up as a sheet
 * from the bottom of the screen, since nothing can be pointed at there.
 * Either way Esc and a press outside close it and the focus goes back to the
 * element that opened it.
 *
 * The children are drawn once, into one element of this component's own
 * (`host`), and the surface that is open puts that element inside itself. So
 * when the width crosses 700px while the popup is open, the popover and the
 * sheet swap around the same children: what is typed in them, and a save's
 * failure state, stay as they are.
 */
export function Popup({
  open,
  onOpenChange,
  anchor,
  anchorRef,
  surfaceRef,
  label,
  heading,
  side,
  align = "start",
  className,
  pad,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What is rendered in place, wide or narrow, when the trigger is the popup's own to draw. */
  anchor?: React.ReactNode;
  /** The trigger the popover sits under; closed menus mount only that trigger. */
  anchorRef: React.RefObject<{ getBoundingClientRect(): DOMRect } | null>;
  /** Ref receiving the rendered dialog surface (popover content or modal sheet) while attached. */
  surfaceRef?: React.Ref<HTMLElement>;
  label: string;
  /** The label as drawn over the content, popover or sheet alike (the same words, with their parts marked); it then
   * names the surface. */
  heading?: React.ReactNode;
  /** The side of its trigger the popover opens on; below it, or above where there is no room, when unsaid. */
  side?: "left";
  align?: "start" | "center" | "end";
  /** The popover's box (its width); the sheet always spans the screen. */
  className?: string;
  /** What the popover's box keeps round what it holds; the sheet keeps its own. */
  pad?: PopoverPad;
  children: React.ReactNode;
}) {
  // The document it opens in (the conversation's own window, when it is drawn there): its focus is what opened it.
  const page = useSurfaceDocument();
  // That window keeps a computer's sizes however narrow it is (variants.css), so it has no sheet.
  const narrow = useNarrow() && page === document;
  const [host] = React.useState(() => document.createElement("div"));
  const headingId = React.useId();
  // The element focused when this opened (and, should it go, what opened the surface it stood in), to give the
  // focus back on close. The anchor is not a Radix trigger and the sheet is mounted before it opens, so neither
  // surface can remember that itself.
  const opener = React.useRef<Element[]>([]);
  const resolveSurface = React.useCallback(
    () => host.closest<HTMLElement>('[role="dialog"]'),
    [host],
  );
  const surfaceRefLatest = React.useRef(surfaceRef);
  const currentSurface = React.useRef<HTMLElement | null>(null);
  const publishSurface = React.useCallback((ref: React.Ref<HTMLElement> | undefined, next: HTMLElement | null) => {
    if (typeof ref === "function") ref(next);
    else if (ref) ref.current = next;
  }, []);
  const assignSurface = React.useCallback((next: HTMLElement | null) => {
    if (currentSurface.current === next) return;
    currentSurface.current = next;
    publishSurface(surfaceRefLatest.current, next);
  }, [publishSurface]);
  React.useLayoutEffect(() => {
    if (surfaceRefLatest.current !== surfaceRef) {
      publishSurface(surfaceRefLatest.current, null);
      surfaceRefLatest.current = surfaceRef;
      publishSurface(surfaceRef, currentSurface.current);
    }
    return () => {
      publishSurface(surfaceRef, null);
    };
  }, [surfaceRef, publishSurface]);
  // Kept on the body and on the whole surface (its heading's buttons included), each time it is written, so whatever
  // inside reads the opener of this opening: the nearest record to an element is the one it reads.
  const remember = React.useCallback(() => {
    rememberOpener(host, opener.current);
    const surface = resolveSurface();
    if (surface) rememberOpener(surface, opener.current);
  }, [host, resolveSurface]);
  // Reattaching even to the same slot removes the focused descendant from the
  // document. Only move the host when the surface actually changes.
  const attach = React.useCallback((slot: HTMLElement | null) => {
    if (!slot) {
      assignSurface(null);
      return;
    }
    if (host.parentNode !== slot) { slot.appendChild(host); remember(); }
    assignSurface(resolveSurface() ?? host);
  }, [host, remember, resolveSurface, assignSurface]);
  const wasOpen = React.useRef(false);
  // What has the focus inside the popup, for the surface that takes over when the width crosses 700px.
  const within = React.useRef<HTMLElement | null>(null);
  React.useLayoutEffect(() => {
    if (open && !wasOpen.current) {
      opener.current = openerChain(page.activeElement);
      remember();
      within.current = null;
    }
    wasOpen.current = open;
  }, [open, page, remember]);
  React.useEffect(() => {
    const note = (event: FocusEvent) => { within.current = event.target as HTMLElement; };
    host.addEventListener("focusin", note);
    return () => host.removeEventListener("focusin", note);
  }, [host]);
  /**
   * The focus a surface starts with, popover or sheet alike. Taking over from the other surface, it is where it was:
   * a row being changed with the keys stays the row the keys change. Newly opened, a part marked `data-popup-focus`
   * (the chosen row of a long list) takes it, brought to the middle of what scrolls it. Else the surface's own start.
   */
  const takeFocus = React.useCallback((event: Event): boolean => {
    const kept = within.current && host.contains(within.current) ? within.current : null;
    const target = kept ?? host.querySelector<HTMLElement>("[data-popup-focus]:not(:disabled)");
    if (!target) return false;
    event.preventDefault();
    if (!kept) (target.closest("label") ?? target).scrollIntoView?.({ block: "center" });
    target.focus({ preventScroll: !kept });
    return true;
  }, [host]);
  // The moving portal host is physically inside the surface but outside its React subtree.
  const keepHostInteraction = (event: Event) => {
    if (event.target instanceof Node && host.contains(event.target)) event.preventDefault();
  };
  return (
    <>
      {narrow ? (
        <>
          {anchor}
          <ModalSheet open={open} onOpenChange={onOpenChange} label={label} heading={heading} returnTo={opener} takeFocus={takeFocus}
            onInteractOutside={keepHostInteraction}>
            <div ref={attach} />
          </ModalSheet>
        </>
      ) : (
        <Popover open={open} onOpenChange={onOpenChange}>
          <PopoverAnchor virtualRef={anchorRef} />
          {anchor}
          {open && (
            <PopoverContent {...heading ? { "aria-labelledby": headingId } : { "aria-label": label }} side={side} align={align} className={className} pad={pad}
              onInteractOutside={keepHostInteraction}
              onOpenAutoFocus={(event) => {
                if (takeFocus(event)) return;
                // The first field or button that is enabled takes the focus, as the dialogs do.
                const content = event.currentTarget;
                const first = content instanceof HTMLElement ? content.querySelector<HTMLElement>(
                  ":is(input, textarea, select, button, [tabindex='0']):not(:disabled)") : null;
                if (first) { event.preventDefault(); first.focus(); }
              }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                giveFocusBackLater(opener.current, page.defaultView);
              }}>
              {heading && <h2 id={headingId} className={POPUP_HEADING}>{heading}</h2>}
              <div ref={attach} />
            </PopoverContent>
          )}
        </Popover>
      )}
      {createPortal(children, host)}
    </>
  );
}


/** A popup's heading, as its sheet draws one. */
const POPUP_HEADING = SHEET_HEADING;
