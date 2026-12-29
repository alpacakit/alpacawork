import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** How far a tooltip sits from the thing it names, and from the window's edge. */
const TIP_OFFSET = 6;
/** A tip waits this long for a resting pointer; one that follows another within the second time shows at once. */
const TIP_DELAY_MS = 600;
const TIP_SKIP_MS = 300;
/** A slow tip waits this long, and always waits: the pointer only passes over its element on the way to using it. */
const TIP_SLOW_DELAY_MS = 1500;

export type TipSide = "top" | "right" | "bottom" | "left";

/**
 * Marks an element's tip (`title` or `inboxTip()`) as slow: it says what a user learns once (a key that does the same
 * thing), so it shows only to a pointer that rests on the element well past the usual wait.
 */
export const SLOW_TIP = { "data-inbox-tip-wait": "slow" } as const;

const parseSide = (raw: string | null): TipSide =>
  raw === "top" || raw === "right" || raw === "bottom" || raw === "left" ? raw : "bottom";

/**
 * Declares an inbox tooltip directly on an element with data attributes, rendered by the single shared layer
 * (`TooltipProvider`). Avoids mounting a per-row or per-button tooltip component tree.
 */
export function inboxTip(
  label: string | null | undefined,
  side?: TipSide,
): { "data-inbox-tip"?: string; "data-inbox-tip-side"?: TipSide } {
  if (!label) return {};
  return side && side !== "bottom"
    ? { "data-inbox-tip": label, "data-inbox-tip-side": side }
    : { "data-inbox-tip": label };
}

/**
 * Names the key that does what an element's button does. Its tip (`title` or `inboxTip()`) ends with it, so every
 * tip writes a key the same way.
 */
export const tipKey = (key: string | undefined) => key ? { "data-inbox-tip-key": key } : {};

/**
 * Every tooltip of the inbox — both elements marked with `inboxTip()` (`data-inbox-tip`) and shared parts with a
 * native `title` — is drawn by this one shared layer. A tip waits for a resting pointer, shows at once when the
 * keyboard walks to a thing, and the next one the pointer moves to shows without waiting. A tip takes no pointer, so it closes as soon as
 * the pointer leaves the thing it names.
 */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <TooltipLayer page={document} />
    </>
  );
}

/**
 * Where a tip of `width` by `height` stands for the thing at `anchor` on `side` (default `"bottom"`), flipping to the
 * opposite side when there is no room and staying inside the window.
 */
export function titleTipPlace(
  anchor: { left: number; top: number; bottom: number; width: number; right?: number; height?: number },
  width: number,
  height: number,
  view: { width: number; height: number },
  side: TipSide = "bottom",
) {
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));
  const anchorRight = anchor.right ?? anchor.left + anchor.width;
  const anchorHeight = anchor.height ?? anchor.bottom - anchor.top;
  let left: number;
  let top: number;
  if (side === "right") {
    const beside = anchorRight + TIP_OFFSET;
    left = beside + width <= view.width - TIP_OFFSET ? beside : Math.max(TIP_OFFSET, anchor.left - TIP_OFFSET - width);
    top = clamp(anchor.top + anchorHeight / 2 - height / 2, TIP_OFFSET, view.height - height - TIP_OFFSET);
  } else if (side === "left") {
    const beside = anchor.left - TIP_OFFSET - width;
    left = beside >= TIP_OFFSET ? beside : Math.min(view.width - width - TIP_OFFSET, anchorRight + TIP_OFFSET);
    top = clamp(anchor.top + anchorHeight / 2 - height / 2, TIP_OFFSET, view.height - height - TIP_OFFSET);
  } else if (side === "top") {
    const over = anchor.top - TIP_OFFSET - height;
    top = over >= TIP_OFFSET ? over : Math.min(view.height - height - TIP_OFFSET, anchor.bottom + TIP_OFFSET);
    left = clamp(anchor.left + anchor.width / 2 - width / 2, TIP_OFFSET, view.width - width - TIP_OFFSET);
  } else {
    const under = anchor.bottom + TIP_OFFSET;
    top = under + height <= view.height - TIP_OFFSET ? under : Math.max(TIP_OFFSET, anchor.top - TIP_OFFSET - height);
    left = clamp(anchor.left + anchor.width / 2 - width / 2, TIP_OFFSET, view.width - width - TIP_OFFSET);
  }
  return { left: Math.round(left), top: Math.round(top) };
}

type TipSource = {
  kind: "data" | "title";
  /** Original attribute text kept so a blanked native `title` is given back once left. */
  raw: string;
  /** Text rendered in the shared tooltip layer, or `null` when native `title` is suppressed without showing a box. */
  text: string | null;
  /** Whether to attach `aria-describedby` when shown (omitted when the tip repeats visible text). */
  describe: boolean;
  side: TipSide;
  /** Whether the tip waits longer (`SLOW_TIP`). */
  slow: boolean;
  /** The key drawn at the tip's end (`tipKey()`). */
  key: string | null;
};

const normalizeText = (value: string) => value.replace(/\s+/g, " ").trim();
// By kind, not `instanceof`: an element of another window (the conversation's own) is of that window's classes.
const isElement = (target: EventTarget | null): target is Element =>
  !!target && "nodeType" in target && target.nodeType === Node.ELEMENT_NODE;
const isSkipped = (node: Element) =>
  node.hasAttribute("hidden") || node.classList.contains("sr-only") || node.namespaceURI === "http://www.w3.org/2000/svg";
const isClipping = (overflow: string) => overflow !== "" && overflow !== "visible";

function visibleText(element: Element): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.nodeValue) parts.push(node.nodeValue);
      return;
    }
    if (!isElement(node) || isSkipped(node)) return;
    for (const child of node.childNodes) walk(child);
  };
  walk(element);
  return normalizeText(parts.join(""));
}

function isTextCut(element: Element): boolean {
  const walk = (node: Element): boolean => {
    if (isSkipped(node)) return false;
    const style = getComputedStyle(node);
    // Check each axis only when it clips overflow (`cap-truncate` clips x with `overflow-y: visible` and `text-box`
    // trimming, where scrollHeight exceeds clientHeight even when nothing is cut). The 1px slack matches `words-cut.ts`.
    if (
      (isClipping(style.overflowX) && node.scrollWidth > node.clientWidth + 1) ||
      (isClipping(style.overflowY) && node.scrollHeight > node.clientHeight + 1)
    ) {
      return true;
    }
    for (const child of node.children) {
      if (walk(child)) return true;
    }
    return false;
  };
  return walk(element);
}

function readTip(element: Element): TipSource | null {
  const slow = element.getAttribute("data-inbox-tip-wait") === "slow";
  const key = element.getAttribute("data-inbox-tip-key");
  if (element.hasAttribute("data-inbox-tip")) {
    const text = element.getAttribute("data-inbox-tip");
    return text
      ? { kind: "data", raw: text, text, describe: true, side: parseSide(element.getAttribute("data-inbox-tip-side")), slow, key }
      : null;
  }
  const raw = element.getAttribute("title");
  if (!raw) return null;
  const normalized = normalizeText(raw);
  if (!normalized) return null;
  // A native title repeating visible text only reveals truncated content: measure truncation once here, still hold and
  // blank `title` so the browser's native box cannot appear, and omit `aria-describedby` so screen readers do not repeat it.
  if (visibleText(element) === normalized) {
    return { kind: "title", raw, text: isTextCut(element) ? raw : null, describe: false, side: "bottom", slow, key };
  }
  return { kind: "title", raw, text: raw, describe: true, side: "bottom", slow, key };
}

/** An element whose tip this layer has taken over: its native `title` stays blank until the layer gives it back. */
type Held = { element: Element; source: TipSource; watch: MutationObserver };

/** The nearest element round `target` with a tip: one already held (its `title` is blank), or one to take. */
function findTip(target: EventTarget | null, held: readonly (Held | null)[]): Held | { element: Element; source: TipSource } | null {
  let node: Element | null = isElement(target) ? target.closest("[data-inbox-tip], [title]") : null;
  while (node) {
    const known = held.find((each) => each?.element === node);
    if (known) return known;
    const source = readTip(node);
    if (source) return { element: node, source };
    node = node.parentElement?.closest("[data-inbox-tip], [title]") ?? null;
  }
  return null;
}

/**
 * The tooltip layer of one window (`page`), for both `data-inbox-tip` attributes and native `title` attributes: the
 * app's own (`TooltipProvider`), and one more for each window of its own it opens.
 *
 * The browser draws a box of its own for a `title` under the pointer whenever it finds one, so a native `title` is
 * blank for as long as the pointer is on its element, whatever becomes of the tip meanwhile (a press, the focus moving
 * to a panel that opened, another window coming forward), and is given back once the pointer has left. Follows live
 * attribute updates on the held elements without observing `body` as a subtree.
 */
export function TooltipLayer({ page }: { page: Document }) {
  const [tip, setTip] = useState<(Pick<TipSource, "side" | "describe" | "key"> & { text: string; anchor: Element }) | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const forgetRef = useRef<(gone: Element) => void>(() => {});
  const tipId = useId();

  useEffect(() => {
    const view = page.defaultView!;
    // What the pointer is on, and what the keyboard walked to; the tip is of the one that came last.
    let pointed: Held | null = null;
    let focused: Held | null = null;
    let current: Held | null = null;
    let timer = 0;
    let shown = false;
    let closedAt = Number.NEGATIVE_INFINITY;

    const hide = () => {
      window.clearTimeout(timer);
      shown = false;
      setTip(null);
    };
    const leave = () => {
      // Only a tip the pointer or the focus moved away from lets the next one show at once: after a press, a key or a
      // scroll closed it, what comes under a still pointer (the page moved) waits like any other.
      if (shown) closedAt = performance.now();
      hide();
      current = null;
    };
    const show = (held: Held) => {
      const { text, side, describe, key } = held.source;
      if (!text || !held.element.isConnected) return;
      shown = true;
      setTip({ text, side, describe, key, anchor: held.element });
    };

    const take = ({ element, source }: { element: Element; source: TipSource }): Held => {
      const native = source.kind === "title";
      const watch = new MutationObserver(() => {
        // Our own blank.
        if (native && element.getAttribute("title") === "") return;
        const next = readTip(element);
        held.source = next?.kind === source.kind ? next : { ...held.source, raw: "", text: null };
        if (native && next?.kind === "title") element.setAttribute("title", "");
        if (held !== current) return;
        if (!held.source.text) hide();
        else if (shown) show(held);
      });
      const held: Held = { element, source, watch };
      if (native) element.setAttribute("title", "");
      watch.observe(element, { attributes: true, attributeFilter: native ? ["title"] : ["data-inbox-tip", "data-inbox-tip-side", "data-inbox-tip-key"] });
      return held;
    };
    const giveBack = (held: Held | null) => {
      if (!held || held === pointed || held === focused) return;
      held.watch.disconnect();
      // Only our own blank is filled again: a title the app set or removed meanwhile is the app's.
      if (held.source.kind === "title" && held.source.raw && held.element.getAttribute("title") === "") {
        held.element.setAttribute("title", held.source.raw);
      }
    };
    /** The pointer is on `next` now, and what the keyboard walked to is over. */
    const pointAt = (next: Held | null) => {
      const before = [pointed, focused];
      pointed = next;
      focused = null;
      before.forEach(giveBack);
    };
    const walkTo = (next: Held | null) => {
      const before = focused;
      focused = next;
      giveBack(before);
    };
    const start = (held: Held, atOnce: boolean) => {
      leave();
      current = held;
      const { text, slow } = held.source;
      if (!text) return;
      // Read after the tip before this one closed (leave, above): the next one nearby does not wait, unless it is slow.
      if (atOnce || (!slow && performance.now() - closedAt < TIP_SKIP_MS)) show(held);
      else timer = window.setTimeout(() => show(held), slow ? TIP_SLOW_DELAY_MS : TIP_DELAY_MS);
    };
    const dismiss = () => {
      leave();
      pointAt(null);
    };
    // The element of the tip shown has left the page; what the pointer is on, if that is another, stays held.
    forgetRef.current = (gone) => {
      if (current?.element === gone) leave();
      if (pointed?.element === gone) return pointAt(null);
      if (focused?.element === gone) walkTo(null);
    };

    // Focus that follows Escape, Enter or Space was not walked to: a surface that closed gave it back, or one that
    // opened took it, and its tip would only lie over what stands there.
    let handed = false;

    const listeners = new view.AbortController();
    const options = { capture: true, signal: listeners.signal };
    view.addEventListener("keydown", (event) => { handed = event.key === "Escape" || event.key === "Enter" || event.key === " "; }, options);
    const point = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const found = findTip(event.target, [pointed, focused]);
      // Entering nothing with a tip ends what the keyboard walked to; only moving about on it does not.
      if (found?.element === pointed?.element && (found || !focused || event.type === "pointermove")) return;
      if (!found) return dismiss();
      const held = "watch" in found ? found : take(found);
      // Onto what the keyboard already shows the tip of: it stays.
      const same = held === current;
      pointAt(held);
      if (!same) start(held, false);
    };
    page.addEventListener("pointerover", point, options);
    // An element given its title while the pointer is already on it (a button that turns off and says why) sends no
    // pointerover; the browser would show that title at the pointer's next move.
    page.addEventListener("pointermove", point, { ...options, passive: true });
    page.addEventListener("focusin", (event) => {
      if (handed || page.documentElement.dataset.input !== "keyboard") return;
      const found = findTip(event.target, [pointed, focused]);
      if (!found || found.element === current?.element) return;
      const held = "watch" in found ? found : take(found);
      walkTo(held);
      start(held, true);
    }, options);
    page.addEventListener("focusout", (event) => {
      if (!current?.element.contains(event.target as Node)) return;
      leave();
      walkTo(null);
    }, options);
    // A press, a key, a scroll, a window resize or another window coming forward ends the tip.
    for (const type of ["pointerdown", "keydown", "scroll", "wheel", "resize"]) {
      view.addEventListener(type, hide, { ...options, passive: true });
    }
    view.addEventListener("blur", hide, { signal: listeners.signal });
    page.documentElement.addEventListener("pointerleave", dismiss, { signal: listeners.signal });
    return () => {
      listeners.abort();
      dismiss();
      forgetRef.current = () => {};
    };
  }, [page]);

  useLayoutEffect(() => {
    const element = box.current;
    if (!tip || !element) return;
    const anchor = tip.anchor;
    const { left, top } = titleTipPlace(anchor.getBoundingClientRect(), element.offsetWidth, element.offsetHeight, {
      width: page.documentElement.clientWidth,
      height: page.documentElement.clientHeight,
    }, tip.side);
    element.style.transform = `translate(${left}px, ${top}px)`;

    // Link the visible tooltip for assistive tech unless it only repeats visible text, preserving existing tokens.
    const before = tip.describe ? anchor.getAttribute("aria-describedby") : null;
    const tokens = before ? before.split(/\s+/).filter(Boolean) : [];
    const added = tip.describe && !tokens.includes(tipId);
    if (added) anchor.setAttribute("aria-describedby", [...tokens, tipId].join(" "));

    // Watch only direct child removals along the anchor's ancestor chain (no subtree observer on body).
    const watch = new MutationObserver(() => {
      if (!anchor.isConnected) forgetRef.current(anchor);
    });
    for (let parent = anchor.parentElement; parent; parent = parent.parentElement) {
      watch.observe(parent, { childList: true });
    }
    return () => {
      watch.disconnect();
      if (added) {
        const now = anchor.getAttribute("aria-describedby");
        if (now) {
          const kept = now.split(/\s+/).filter((id) => id && id !== tipId);
          if (kept.length) anchor.setAttribute("aria-describedby", kept.join(" "));
          else anchor.removeAttribute("aria-describedby");
        }
      }
    };
  }, [page, tip, tipId]);

  return tip
    ? createPortal(
        <div ref={box} data-inbox-title-tip className="pointer-events-none fixed start-0 top-0 z-(--layer-popover)">
          <div id={tipId} role="tooltip" data-inbox-tooltip
            className="max-w-[min(20rem,calc(100vw-0.75rem))] rounded-control bg-ink-fill px-2 py-1 text-xs font-medium whitespace-pre-line wrap-anywhere text-on-ink-fill">
            {tip.text}{tip.key && <>{" "}<kbd className="ms-1 font-sans font-normal whitespace-nowrap opacity-75">{tip.key}</kbd></>}</div>
        </div>,
        page.body,
      )
    : null;
}
