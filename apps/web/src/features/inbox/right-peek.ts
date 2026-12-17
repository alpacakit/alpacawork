import { deskLayout } from "./desk-preferences";
import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { openerChain } from "@/lib/focus-return";
import { type InboxSectionKey } from "./state";

const PEEK_OPEN_DELAY_MS = 120;
const PEEK_CLOSE_DELAY_MS = 300;
const PANEL = "[data-inbox-right-panel]";
const PIN = "[data-inbox-right-pin]";
const FOCUSABLE = ":is(button, a[href], input, select, textarea, [tabindex]):not(:disabled):not([tabindex='-1'])";
type PeekState =
  | { phase: "closed"; instant?: boolean }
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
 * Owns hover intent, dismissal and focus for the unpinned panel. The panel belongs to
 * the column, not to the task it shows: picking another task or opening a tab from inside it changes what the middle
 * shows and leaves the panel open, until the pointer or the focus leaves it. When the focus leaves because the thing
 * that held it is gone, it goes back to the strip instead of nowhere.
 */
export function useRightPeek(pinned: boolean, request?: object, visible = true) {
  const [presentation, setPresentation] = useState<PeekState>(CLOSED);
  const peek = !pinned && presentation.phase === "peek";
  const mode = pinned ? "pinned" : peek ? "peek" : "closed";
  const instant = mode === "closed" && presentation.phase === "closed" && !!presentation.instant;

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

  const dismiss = useCallback(() => {
    cancelHover();
    cancelAnimationFrame(frame.current);
    setPresentation((current) => current.phase === "peek" ? { phase: "closed" } : current);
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
    dismiss();
  }, [dismiss]);

  // A temporary opening belongs to the strip. Pinning, including by widening the stage, ends it.
  useLayoutEffect(() => {
    cancelHover();
    setPresentation(CLOSED);
  }, [pinned, cancelHover]);

  const lastRequest = useRef(request);
  useLayoutEffect(() => {
    if (lastRequest.current !== request && request && !pinned) {
      cancelHover();
      trigger.current = null;
      setPresentation({ phase: "peek", closeOnMouseLeave: false });
    }
    lastRequest.current = request;
  }, [request, pinned, cancelHover]);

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

    at.addEventListener("pointerdown", (event) => {
      if (includes(event.target)) {
        pointerType.current = event.pointerType;
        pressed.current.add(event.pointerId);
      } else if (root.dataset.inboxRight === "peek") dismiss();
      else cancelHover();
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
        const lost = at.activeElement === at.body;
        dismiss();
        // The focused thing left the page (a task picked by keyboard redraws the panel): the reader stays at the strip.
        if (lost) frame.current = requestAnimationFrame(() => focusStrip(root, trigger.current));
      });
    }, options);
    return () => listeners.abort();
  }, [visible, cancelHover, closeAfterLeave, dismiss]);

  function afterLayout(run: (root: HTMLDivElement) => void) {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      if (rootRef.current) run(rootRef.current);
    });
  }

  function open(opener: HTMLButtonElement | null, closeOnMouseLeave: boolean) {
    cancelHover();
    trigger.current = opener;
    setPresentation({ phase: "peek", closeOnMouseLeave });
  }

  function onPointerEnter(event: PointerEvent) {
    if (event.pointerType !== "mouse") return;
    const intent = hover.current;
    intent.inside = true;
    cancelHover();
    if (!event.buttons) pressed.current.delete(event.pointerId);
    if (!pinned && !peek && !intent.waitForLeave) {
      const panel = rootRef.current?.querySelector<HTMLElement>(PANEL);
      const fadingOut = panel != null && Number.parseFloat(getComputedStyle(panel).opacity) > 0;
      if (fadingOut) open(null, true);
      else intent.timer = window.setTimeout(() => open(null, true), PEEK_OPEN_DELAY_MS);
    }
  }

  function onPointerLeave(event: PointerEvent) {
    if (event.pointerType !== "mouse") return;
    const intent = hover.current;
    intent.inside = false;
    intent.waitForLeave = false;
    cancelHover();
    if (!peek || !presentation.closeOnMouseLeave) return;
    intent.timer = window.setTimeout(() => {
      intent.closeDue = true;
      closeAfterLeave();
    }, PEEK_CLOSE_DELAY_MS);
  }

  function openTab(event: MouseEvent<HTMLButtonElement>) {
    open(event.currentTarget, event.detail !== 0 && pointerType.current !== "touch");
  }

  function openSection(key: InboxSectionKey, event: MouseEvent<HTMLButtonElement>) {
    const byKeyboard = event.detail === 0;
    openTab(event);
    afterLayout((root) => {
      const scroll = root.querySelector<HTMLElement>(`${PANEL} [data-widget-right]`);
      const section = scroll?.querySelector<HTMLElement>(`[data-inbox-widget="${key}"]`);
      if (!scroll || !section) return;
      // Scrolling the section into view can also scroll the page while the panel slides in.
      scroll.scrollTop += section.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
      if (!byKeyboard) return;
      const first = section.matches(FOCUSABLE) ? section
        : [...section.querySelectorAll<HTMLElement>(FOCUSABLE)].find((element) => element.getClientRects().length);
      (first ?? section).focus({ preventScroll: true });
    });
  }

  function togglePin() {
    hover.current.waitForLeave = pinned && hover.current.inside;
    const layout = deskLayout.get();
    deskLayout.set({ ...layout, rightFolded: pinned });
    afterLayout((root) => root.querySelector<HTMLButtonElement>(PIN)?.focus({ preventScroll: true }));
  }

  useEscapeLayer(peek, ESCAPE_LAYER.popup - 1, (event) => {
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
    rootRef,
    onPointerEnter,
    onPointerLeave,
    openSection,
    openTab,
    togglePin,
    onPanelPointerDown(event: PointerEvent<HTMLElement>) {
      const target = event.target;
      // A mouse press still activates panel buttons, but must not take the focus that holds peek open.
      if (peek && event.pointerType === "mouse" && event.button === 0 && target instanceof Element
        && event.currentTarget.contains(target) && target.closest("button")) {
        event.preventDefault();
      }
    },
  };
}
