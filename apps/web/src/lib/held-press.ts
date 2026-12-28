import { useLayoutEffect } from "react";

/** Names what a button stands for, where another may stand for the same once the content is laid out anew. */
export const heldAs = (name: string) => ({ "data-held-as": name });

/**
 * What was pressed last in the scroll box stands where it was in it while its content is laid out anew: a tab opened
 * beside it, or closed again, changes the box's width, and so the height of all that is above what was pressed. A part
 * drawn anew for the width takes what was pressed with it: what stands for the same now (`heldAs`) takes its place, and
 * without one the nearest of what it stood in is held instead.
 */
export function useHeldPress(box: HTMLElement | null) {
  useLayoutEffect(() => {
    if (!box || typeof ResizeObserver === "undefined") return;
    let held: { element: Element; top: number }[] = [], width = box.clientWidth;
    const topOf = (element: Element) => element.getBoundingClientRect().top - box.getBoundingClientRect().top;
    const nameOf = () => held[0]?.element.getAttribute("data-held-as");
    const renew = () => {
      const [pressed] = held, name = nameOf();
      if (!pressed || pressed.element.isConnected || !name) return;
      const now = box.querySelector(`[data-held-as="${CSS.escape(name)}"]`);
      if (now) held[0] = { element: now, top: pressed.top };
    };
    const listeners = new AbortController();
    const options = { capture: true, passive: true, signal: listeners.signal };
    box.addEventListener("click", ({ target }) => {
      held = [];
      let element = target instanceof Element ? target.closest("button, a, [role=button]") : null;
      for (; element && element !== box; element = element.parentElement) held.push({ element, top: topOf(element) });
    }, options);
    // The person moved the box: what was pressed is held where they left it, and no more once it is out of sight. A move
    // that comes with a new width is the browser's own.
    box.addEventListener("scroll", ({ target }) => {
      if (target !== box || box.clientWidth !== width) return;
      renew();
      // One with a name is waited for: what stands for it may still be read.
      held = held.filter(({ element }, index) => element.isConnected || index === 0 && nameOf()).map(({ element, top }) => ({ element, top: element.isConnected ? topOf(element) : top }));
      if (held[0] && (held[0].top < 0 || held[0].top >= box.clientHeight)) held = [];
    }, options);
    const resized = new ResizeObserver(() => {
      renew();
      const still = held.find(({ element }) => element.isConnected);
      if (!box.clientHeight) return;
      width = box.clientWidth;
      if (still) box.scrollTop += topOf(still.element) - still.top;
    });
    for (const part of [box, ...box.children]) resized.observe(part);
    return () => { listeners.abort(); resized.disconnect(); };
  }, [box]);
}
