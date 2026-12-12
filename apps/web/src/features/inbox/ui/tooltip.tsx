import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Tooltip as TooltipPrimitive } from "radix-ui";

/** How far a tooltip sits from the thing it names, and from the window's edge. */
const TIP_OFFSET = 6;
/** A tip waits this long for a resting pointer; one that follows another within the second time shows at once. */
const TIP_DELAY_MS = 600;
const TIP_SKIP_MS = 300;

/**
 * Every tooltip of the inbox: shadcn's Tooltip provider for the tips the inbox sets itself (IconTip), and the
 * layer that shows the shared parts' native `title` the same way (TitleTips). A tip waits for a resting pointer, shows
 * at once on keyboard focus, and the next one the pointer moves to shows without waiting. A tip cannot be hovered (it
 * takes no pointer), so it closes as soon as the pointer leaves the thing it names.
 */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <TooltipPrimitive.Provider delayDuration={TIP_DELAY_MS} skipDelayDuration={TIP_SKIP_MS} disableHoverableContent>
      {children}
      <TitleTips />
    </TooltipPrimitive.Provider>
  );
}

/**
 * What the inbox's own parts say on hover and focus: the name of an icon-only button (it keeps its `aria-label`),
 * the word of a mark, the whole of a line that is cut off. It replaces the native `title`, which the inbox's parts
 * do not use. Its look is the tooltip role in `system.css`.
 */
export function IconTip({
  label,
  side = "bottom",
  children,
}: {
  label: string;
  side?: "top" | "right" | "bottom" | "left";
  children: ReactElement;
}) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content data-inbox-tooltip side={side} sideOffset={TIP_OFFSET} collisionPadding={TIP_OFFSET}>
          {label}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

/** Where a tip of `width` by `height` stands for the thing at `anchor`: under its middle, over it when there is no room under, kept inside the window. */
export function titleTipPlace(
  anchor: { left: number; top: number; bottom: number; width: number },
  width: number,
  height: number,
  view: { width: number; height: number },
) {
  const under = anchor.bottom + TIP_OFFSET;
  const top = under + height <= view.height - TIP_OFFSET ? under : Math.max(TIP_OFFSET, anchor.top - TIP_OFFSET - height);
  const left = Math.max(TIP_OFFSET, Math.min(anchor.left + anchor.width / 2 - width / 2, view.width - width - TIP_OFFSET));
  return { left: Math.round(left), top: Math.round(top) };
}

/**
 * The shared parts name things with the native `title`, which the browser draws as its own grey box. While the inbox
 * is on the screen, this layer shows each `title` as the same tip as IconTip instead: the element under the pointer (or
 * holding the keyboard focus) has its title blanked for that time, so the browser draws nothing, and gets it back when
 * the pointer or the focus leaves. A title the app changes meanwhile is followed; one it removes stays removed.
 */
function TitleTips() {
  const [tip, setTip] = useState<{ text: string; anchor: Element } | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let held: { element: Element; text: string | null; watch: MutationObserver } | null = null;
    let timer = 0;
    let shown = false;
    let closedAt = Number.NEGATIVE_INFINITY;

    const hide = () => {
      window.clearTimeout(timer);
      shown = false;
      setTip(null);
    };
    const release = () => {
      // Only a tip the pointer or the focus moved away from lets the next one show at once: after a press, a key or a
      // scroll closed it, what comes under a still pointer (the page moved) waits like any other.
      if (shown) closedAt = performance.now();
      hide();
      if (!held) return;
      held.watch.disconnect();
      // Only our own blank is filled again: a title the app set or removed meanwhile is the app's.
      if (held.text !== null && held.element.getAttribute("title") === "") held.element.setAttribute("title", held.text);
      held = null;
    };
    const hold = (element: Element, atOnce: boolean) => {
      const text = element.getAttribute("title");
      release();
      if (!text) return;
      const show = () => {
        if (!held?.text || !held.element.isConnected) return;
        shown = true;
        setTip({ text: held.text, anchor: held.element });
      };
      const watch = new MutationObserver(() => {
        if (!held) return;
        const now = held.element.getAttribute("title");
        if (now === "") return;
        held.text = now;
        if (now === null) return hide();
        held.element.setAttribute("title", "");
        if (shown) show();
      });
      held = { element, text, watch };
      element.setAttribute("title", "");
      watch.observe(element, { attributes: true, attributeFilter: ["title"] });
      // Read after the tip before this one closed (release, above): the next one nearby does not wait.
      if (atOnce || performance.now() - closedAt < TIP_SKIP_MS) show();
      else timer = window.setTimeout(show, TIP_DELAY_MS);
    };
    const titled = (target: EventTarget | null) => (target instanceof Element ? target.closest("[title]") : null);

    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    document.addEventListener("pointerover", (event) => {
      if (event.pointerType !== "mouse") return;
      const element = titled(event.target);
      if (element === (held?.element ?? null)) return;
      if (element) hold(element, false);
      else release();
    }, options);
    document.addEventListener("focusin", (event) => {
      const element = titled(event.target);
      if (element && element !== held?.element && document.documentElement.dataset.input === "keyboard") hold(element, true);
    }, options);
    document.addEventListener("focusout", (event) => {
      if (held && event.target instanceof Node && held.element.contains(event.target)) release();
    }, options);
    // A press, a key or a scroll ends the tip; the title stays blank until the pointer leaves, so the grey box cannot follow.
    for (const type of ["pointerdown", "keydown", "scroll", "wheel"]) document.addEventListener(type, hide, { ...options, passive: true });
    document.documentElement.addEventListener("pointerleave", release, { signal: listeners.signal });
    window.addEventListener("blur", release, { signal: listeners.signal });
    return () => {
      listeners.abort();
      release();
    };
  }, []);

  useLayoutEffect(() => {
    const element = box.current;
    if (!tip || !element) return;
    const { left, top } = titleTipPlace(tip.anchor.getBoundingClientRect(), element.offsetWidth, element.offsetHeight, {
      width: document.documentElement.clientWidth,
      height: document.documentElement.clientHeight,
    });
    element.style.transform = `translate(${left}px, ${top}px)`;
    // The named thing can leave the page with no pointer or focus event.
    const watch = new MutationObserver(() => {
      if (!tip.anchor.isConnected) setTip(null);
    });
    watch.observe(document.body, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [tip]);

  return tip
    ? createPortal(
        // A box of its own around the tip, as Radix gives IconTip's: it takes the place, the tip inside takes the look.
        <div ref={box} data-inbox-title-tip aria-hidden="true">
          <div data-inbox-tooltip>{tip.text}</div>
        </div>,
        document.body,
      )
    : null;
}
