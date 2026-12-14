import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** How far a tooltip sits from the thing it names, and from the window's edge. */
const TIP_OFFSET = 6;
/** A tip waits this long for a resting pointer; one that follows another within the second time shows at once. */
const TIP_DELAY_MS = 600;
const TIP_SKIP_MS = 300;

export type TipSide = "top" | "right" | "bottom" | "left";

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
 * Every tooltip of the inbox — both elements marked with `inboxTip()` (`data-inbox-tip`) and shared parts with a
 * native `title` — is drawn by this one shared layer. A tip waits for a resting pointer, shows at once on keyboard
 * focus, and the next one the pointer moves to shows without waiting. A tip takes no pointer, so it closes as soon as
 * the pointer leaves the thing it names.
 */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <TooltipLayer />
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

type TipSource = { kind: "data" | "title"; text: string; side: TipSide };

const normalizeText = (value: string) => value.replace(/\s+/g, " ").trim();

function visibleText(element: Element): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.nodeValue) parts.push(node.nodeValue);
      return;
    }
    if (!(node instanceof Element)) return;
    if (node.hasAttribute("hidden") || node.classList.contains("sr-only") || node instanceof SVGElement) return;
    for (const child of node.childNodes) walk(child);
  };
  walk(element);
  return normalizeText(parts.join(""));
}

function readTip(element: Element): TipSource | null {
  if (element.hasAttribute("data-inbox-tip")) {
    const text = element.getAttribute("data-inbox-tip");
    return text ? { kind: "data", text, side: parseSide(element.getAttribute("data-inbox-tip-side")) } : null;
  }
  const text = element.getAttribute("title");
  if (!text) return null;
  // A native title that only repeats what is already visibly written adds nothing for sighted users and duplicates
  // assistive-technology announcements.
  const normalized = normalizeText(text);
  if (!normalized || visibleText(element) === normalized) return null;
  return { kind: "title", text, side: "bottom" };
}

function findTipTarget(target: EventTarget | null, heldElement: Element | null): Element | null {
  let node: Element | null = target instanceof Element ? target.closest("[data-inbox-tip], [title]") : null;
  while (node) {
    if (node === heldElement) return node;
    if (readTip(node)) return node;
    node = node.parentElement?.closest("[data-inbox-tip], [title]") ?? null;
  }
  return null;
}

/**
 * Single document-level tooltip layer for both `data-inbox-tip` attributes and native `title` attributes.
 * For native `title`, blanks the attribute while held so the browser does not draw its own box and restores it on
 * release. Follows live attribute updates on the held element without observing `document.body` as a subtree.
 */
function TooltipLayer() {
  const [tip, setTip] = useState<{ text: string; side: TipSide; anchor: Element } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const releaseRef = useRef<() => void>(() => {});
  const tipId = useId();

  useEffect(() => {
    let held: { element: Element; kind: "data" | "title"; text: string | null; side: TipSide; watch: MutationObserver } | null = null;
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
      if (held.kind === "title" && held.text !== null && held.element.getAttribute("title") === "") {
        held.element.setAttribute("title", held.text);
      }
      held = null;
    };
    releaseRef.current = release;

    const hold = (element: Element, atOnce: boolean) => {
      const source = readTip(element);
      release();
      if (!source) return;
      const show = () => {
        if (!held?.text || !held.element.isConnected) return;
        shown = true;
        setTip({ text: held.text, side: held.side, anchor: held.element });
      };
      const watch = new MutationObserver(() => {
        if (!held) return;
        if (held.kind === "title" && held.element.getAttribute("title") === "") return;
        const next = readTip(held.element);
        if (!next || next.kind !== held.kind) {
          held.text = null;
          return hide();
        }
        held.text = next.text;
        held.side = next.side;
        if (held.kind === "title") held.element.setAttribute("title", "");
        if (shown) show();
      });
      held = { element, kind: source.kind, text: source.text, side: source.side, watch };
      if (source.kind === "title") {
        element.setAttribute("title", "");
        watch.observe(element, { attributes: true, attributeFilter: ["title"] });
      } else {
        watch.observe(element, { attributes: true, attributeFilter: ["data-inbox-tip", "data-inbox-tip-side"] });
      }
      // Read after the tip before this one closed (release, above): the next one nearby does not wait.
      if (atOnce || performance.now() - closedAt < TIP_SKIP_MS) show();
      else timer = window.setTimeout(show, TIP_DELAY_MS);
    };

    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    document.addEventListener("pointerover", (event) => {
      if (event.pointerType !== "mouse") return;
      const element = findTipTarget(event.target, held?.element ?? null);
      if (element === (held?.element ?? null)) return;
      if (element) hold(element, false);
      else release();
    }, options);
    document.addEventListener("focusin", (event) => {
      const element = findTipTarget(event.target, held?.element ?? null);
      if (element && element !== held?.element && document.documentElement.dataset.input === "keyboard") hold(element, true);
    }, options);
    document.addEventListener("focusout", (event) => {
      if (held && event.target instanceof Node && held.element.contains(event.target)) release();
    }, options);
    // A press, a key, a scroll or a window resize ends the tip; a native title stays blank until the pointer leaves,
    // so the browser's grey box cannot follow.
    for (const type of ["pointerdown", "keydown", "scroll", "wheel", "resize"]) {
      window.addEventListener(type, hide, { ...options, passive: true });
    }
    document.documentElement.addEventListener("pointerleave", release, { signal: listeners.signal });
    window.addEventListener("blur", release, { signal: listeners.signal });
    return () => {
      listeners.abort();
      release();
      releaseRef.current = () => {};
    };
  }, []);

  useLayoutEffect(() => {
    const element = box.current;
    if (!tip || !element) return;
    const anchor = tip.anchor;
    const { left, top } = titleTipPlace(anchor.getBoundingClientRect(), element.offsetWidth, element.offsetHeight, {
      width: document.documentElement.clientWidth,
      height: document.documentElement.clientHeight,
    }, tip.side);
    element.style.transform = `translate(${left}px, ${top}px)`;

    // Link the visible tooltip for assistive tech, preserving any existing aria-describedby tokens.
    const before = anchor.getAttribute("aria-describedby");
    const tokens = before ? before.split(/\s+/).filter(Boolean) : [];
    const added = !tokens.includes(tipId);
    if (added) anchor.setAttribute("aria-describedby", [...tokens, tipId].join(" "));

    // Watch only direct child removals along the anchor's ancestor chain (no subtree observer on body).
    const watch = new MutationObserver(() => {
      if (!anchor.isConnected) releaseRef.current();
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
  }, [tip, tipId]);

  return tip
    ? createPortal(
        <div ref={box} data-inbox-title-tip>
          <div id={tipId} role="tooltip" data-inbox-tooltip>{tip.text}</div>
        </div>,
        document.body,
      )
    : null;
}
