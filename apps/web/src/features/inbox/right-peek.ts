import { focusLatestDeskTab } from "./desk-tabs";
import { overviewPin } from "./preferences";
import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { openerChain } from "@/lib/focus-return";
import { scrollToward } from "@/lib/scroll-toward";
import type { InboxSectionKey } from "./overview-layout";

const PEEK_OPEN_DELAY_MS = 120;
const PEEK_CLOSE_DELAY_MS = 300;
const PANEL = "[data-inbox-right-panel]";
const PIN = "[data-inbox-right-pin]";
const FOCUSABLE = ":is(button, a[href], input, select, textarea, [tabindex]):not(:disabled):not([tabindex='-1'])";
/** What opens a tab of the desk, or names the one already in sight there. */
const SHOWS_TAB = ":is([data-active], [data-widget-open], [data-widget-body-open], [data-card-set-up])";
type ExitCause = "pointer-leave" | "dismiss";
type PeekState =
  | { phase: "closed"; instant?: boolean }
  | { phase: "closing"; cause: ExitCause }
  | { phase: "peek"; closeOnMouseLeave: boolean };

const CLOSED: PeekState = { phase: "closed", instant: true };

/** Puts the focus on the strip the panel opened from: the button that opened it, or its first control if that one is gone. */
function focusStrip(root: HTMLElement, opener: HTMLButtonElement | null) {
  const strip = root.querySelector("[data-inbox-right-strip]");
  (opener && strip?.contains(opener) ? opener : strip?.querySelector<HTMLElement>(FOCUSABLE))?.focus({ preventScroll: true });
}

function ownedPopovers(root: HTMLElement) {
  const triggers = root.querySelectorAll('[aria-haspopup][aria-expanded="true"][aria-controls]');
  const linked = new Set([...triggers].map((trigger) => trigger.getAttribute("aria-controls")));
  return [...root.ownerDocument.querySelectorAll('[data-slot="popover-content"], [role="dialog"][data-state="open"]')]
    .filter((popover) => popover.getAttribute("data-state") !== "closed"
      && (root.contains(popover) || linked.has(popover.id)
        || openerChain(popover.firstElementChild).some((opener) => root.contains(opener))));
}

/**
 * Owns hover intent, dismissal and focus for the unpinned panel. Opening something from it (`opened` changes), or
 * choosing what is open already, puts it away, so that tab is in sight, and it stays away until the pointer has left. Mouse openings follow the
 * pointer, and keyboard openings follow focus.
 */
export function useRightPeek(pinned: boolean, opened: string) {
  const [presentation, setPresentation] = useState<PeekState>(CLOSED);
  const peek = !pinned && presentation.phase === "peek";
  const mode = pinned ? "pinned" : peek ? "peek" : "closed";
  const instant = mode === "closed" && presentation.phase === "closed" && !!presentation.instant;
  const exit = !pinned && presentation.phase === "closing" ? presentation.cause : undefined;
  const closing = exit !== undefined;
  const canReturn = exit === "pointer-leave";

  const rootRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const frame = useRef(0);
  const hover = useRef({
    inside: false,
    waitForLeave: false,
    timer: 0,
    closeDue: false,
    watch: null as MutationObserver | null,
  });
  const pressed = useRef(new Set<number>());
  const pointerType = useRef("");

  const cancelHover = useCallback(() => {
    const intent = hover.current;
    window.clearTimeout(intent.timer);
    intent.closeDue = false;
    intent.watch?.disconnect();
    intent.watch = null;
  }, []);

  const dismiss = useCallback((cause: ExitCause = "dismiss") => {
    cancelHover();
    cancelAnimationFrame(frame.current);
    setPresentation((current) => {
      if (current.phase === "peek" || current.phase === "closing" && current.cause !== cause) {
        return { phase: "closing", cause };
      }
      return current;
    });
  }, [cancelHover]);

  const closeAfterLeave = useCallback(function check() {
    const root = rootRef.current;
    const intent = hover.current;
    if (!root || !intent.closeDue) return;
    if (ownedPopovers(root).length) {
      // A portaled popover can close without any pointer or focus event inside the column.
      if (!intent.watch) {
        intent.watch = new MutationObserver(check);
        intent.watch.observe(root.ownerDocument.body, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["data-state", "aria-expanded"],
        });
      }
      return;
    }
    intent.watch?.disconnect();
    intent.watch = null;
    if (pressed.current.size || root.querySelector(PANEL)?.contains(root.ownerDocument.activeElement)) return;
    dismiss("pointer-leave");
  }, [dismiss]);

  const open = useCallback((opener: HTMLButtonElement | null, closeOnMouseLeave: boolean) => {
    cancelHover();
    trigger.current = opener;
    setPresentation({ phase: "peek", closeOnMouseLeave });
  }, [cancelHover]);

  const onPointerEnter = useEffectEvent((event: globalThis.PointerEvent) => {
    const intent = hover.current;
    intent.inside = true;
    cancelHover();
    if (!event.buttons) pressed.current.delete(event.pointerId);
    if (!pinned && !peek && !intent.waitForLeave) {
      if (canReturn) open(null, true);
      else intent.timer = window.setTimeout(() => open(null, true), PEEK_OPEN_DELAY_MS);
    }
  });

  const onPointerLeave = useEffectEvent(() => {
    const intent = hover.current;
    intent.inside = false;
    intent.waitForLeave = false;
    cancelHover();
    if (!peek || !presentation.closeOnMouseLeave) return;
    intent.timer = window.setTimeout(() => {
      intent.closeDue = true;
      closeAfterLeave();
    }, PEEK_CLOSE_DELAY_MS);
  });

  const onFocusLeave = useEffectEvent((root: HTMLElement, lost: boolean) => {
    if (presentation.phase === "peek" && presentation.closeOnMouseLeave) {
      closeAfterLeave();
      return;
    }
    dismiss();
    // When a keyboard action removes the focused control, return focus to the strip.
    if (lost) frame.current = requestAnimationFrame(() => focusStrip(root, trigger.current));
  });

  const onOutsidePress = useEffectEvent(() => {
    if (peek || canReturn) dismiss();
    else cancelHover();
  });

  // Keep the painted preview alive until its transition ends. Reopening cancels release.
  useLayoutEffect(() => {
    if (!closing) return;
    let active = true;
    const release = requestAnimationFrame(() => {
      const moves = rootRef.current?.querySelector(PANEL)?.getAnimations?.() ?? [];
      void Promise.allSettled(moves.map(move => move.finished)).then(() => {
        if (active) setPresentation(current => current.phase === "closing" ? { phase: "closed" } : current);
      });
    });
    return () => {
      active = false;
      cancelAnimationFrame(release);
    };
  }, [closing]);

  // A temporary opening belongs to the strip. Pinning ends it.
  useLayoutEffect(() => {
    cancelHover();
    setPresentation(CLOSED);
  }, [pinned, cancelHover]);

  const makeWay = useEffectEvent(() => {
    if (!peek) return;
    hover.current.waitForLeave = hover.current.inside;
    dismiss();
    const root = rootRef.current;
    if (root?.contains(root.ownerDocument.activeElement)) focusLatestDeskTab();
  });
  const lastOpened = useRef(opened);
  useLayoutEffect(() => {
    if (lastOpened.current === opened) return;
    lastOpened.current = opened;
    makeWay();
  }, [opened]);

  useLayoutEffect(() => () => {
    cancelHover();
    cancelAnimationFrame(frame.current);
  }, [cancelHover]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const at = root.ownerDocument;
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    const includes = (target: EventTarget | null) =>
      target instanceof Node && (root.contains(target) || ownedPopovers(root).some((popover) => popover.contains(target)));

    // Overview is portaled into the panel, so decide inside and outside by DOM boundaries, not React's tree.
    const crossesBoundary = (event: globalThis.PointerEvent) =>
      event.pointerType === "mouse" && !(event.relatedTarget instanceof Node && root.contains(event.relatedTarget));
    root.addEventListener("pointerover", (event) => {
      if (crossesBoundary(event)) onPointerEnter(event);
    }, { signal: listeners.signal });
    root.addEventListener("pointerout", (event) => {
      if (crossesBoundary(event)) onPointerLeave();
    }, { signal: listeners.signal });

    root.addEventListener("click", (event) => {
      if (event.target instanceof Element && event.target.closest(`${PANEL} :is(button, a)`)?.matches(SHOWS_TAB)) makeWay();
    }, { signal: listeners.signal });

    at.addEventListener("pointerdown", (event) => {
      const target = event.target;
      if (includes(target)) {
        pointerType.current = event.pointerType;
        pressed.current.add(event.pointerId);
        // A mouse press still works a button or the border without moving the focus that holds peek open.
        if (root.dataset.inboxRight === "peek" && event.pointerType === "mouse" && event.button === 0
          && target instanceof Element && target.closest(`${PANEL} :is(button, [role='separator'])`)) {
          event.preventDefault();
        }
      } else onOutsidePress();
    }, options);
    const release = (event: globalThis.PointerEvent) => {
      pressed.current.delete(event.pointerId);
      closeAfterLeave();
    };
    at.addEventListener("pointerup", release, options);
    at.addEventListener("pointercancel", release, options);
    at.addEventListener("focusout", (event) => {
      if (root.dataset.inboxRight !== "peek" || !includes(event.target)) return;
      if (event.relatedTarget instanceof Node && root.contains(event.relatedTarget)) return;
      const fromColumn = root.contains(event.target as Node);
      // Focus can still be on the body during focusout, before the browser emits focusin.
      requestAnimationFrame(() => {
        if (listeners.signal.aborted || root.dataset.inboxRight !== "peek" || includes(at.activeElement)) return;
        // A closing popup returns focus on the next frame.
        if (!fromColumn && at.activeElement === at.body) return;
        onFocusLeave(root, at.activeElement === at.body);
      });
    }, options);
    return () => listeners.abort();
  }, [closeAfterLeave]);

  function afterLayout(run: (root: HTMLDivElement) => void) {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      if (rootRef.current) run(rootRef.current);
    });
  }

  function openSection(key: InboxSectionKey, event: MouseEvent<HTMLButtonElement>) {
    const byKeyboard = event.detail === 0;
    open(event.currentTarget, !byKeyboard && pointerType.current !== "touch");
    afterLayout((root) => {
      const scroll = root.querySelector<HTMLElement>(`${PANEL} [data-widget-right]`);
      const section = scroll?.querySelector<HTMLElement>(`[data-inbox-widget="${key}"]`);
      const card = section?.closest<HTMLElement>("[data-overview-card]"), list = section?.closest<HTMLElement>("[data-overview-list]");
      if (!scroll || !section || !card || !list) return;
      // Scrolling the card into view can also scroll the page while the panel slides in. It lands as far under the
      // panel's heading as the first card stands.
      const room = Number.parseFloat(getComputedStyle(card).scrollMarginTop) || 0;
      // Over a panel already in sight the cards scroll past to the one asked for; one just opening starts at it.
      scrollToward(scroll, list, () => card.isConnected
        ? Math.max(0, scroll.scrollTop + card.getBoundingClientRect().top - scroll.getBoundingClientRect().top - room)
        : null, peek);
      if (!byKeyboard) return;
      const first = section.matches(FOCUSABLE) ? section
        : [...section.querySelectorAll<HTMLElement>(FOCUSABLE)].find((element) => element.getClientRects().length);
      (first ?? section).focus({ preventScroll: true });
    });
  }

  function togglePin() {
    hover.current.waitForLeave = pinned && hover.current.inside;
    overviewPin.set(!pinned);
    afterLayout((root) => root.querySelector<HTMLButtonElement>(PIN)?.focus({ preventScroll: true }));
  }

  useEscapeLayer(peek || canReturn, ESCAPE_LAYER.popup - 1, (event) => {
    const target = event.target;
    if (target instanceof Element && !rootRef.current?.contains(target)
      && target.matches("input, textarea, select, [contenteditable]")) return false;
    dismiss();
    afterLayout((root) => focusStrip(root, trigger.current));
  });

  return {
    mode,
    pinned,
    peek,
    instant,
    exit,
    rootRef,
    openSection,
    togglePin,
  };
}
