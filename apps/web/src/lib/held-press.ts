import { useLayoutEffect } from "react";
import { readingKeeper } from "./keep-reading";

/** Names what a button stands for, where another may stand for the same once the content is laid out anew. */
export const heldAs = (name: string) => ({ "data-held-as": name });

/**
 * What was pressed last in the scroll box stands where it was in it while its content is laid out anew: a tab opened
 * beside it, or closed again, changes the box's width, and so the height of all that is above what was pressed. A part
 * drawn anew for the width takes what was pressed with it: what stands for the same now (`heldAs`) takes its place, and
 * without one the nearest of what it stood in is held instead. Where the content ends too soon to be scrolled that far,
 * the box lends the room missing under it, for as long as what was pressed is held there. In a column whose
 * reading is kept (`keepReading`), what was pressed is held before what is read first.
 */
export function useHeldPress(box: HTMLElement | null) {
  useLayoutEffect(() => {
    if (!box || typeof ResizeObserver === "undefined") return;
    let held: { element: Element; top: number }[] = [];
    // Where the box was scrolled to as its content was last answered or moved by the person, and how far it could be.
    let stood = { top: 0, room: 0 };
    const stand = () => { stood = { top: box.scrollTop, room: box.scrollHeight - box.clientHeight }; };
    const topOf = (element: Element) => element.getBoundingClientRect().top - box.getBoundingClientRect().top;
    let pressed: Element | null = null;
    // A margin is no part of a size observed here: lending room is no new layout to answer.
    const lend = (missing: number) => {
      const end = box.lastElementChild;
      if (!(end instanceof HTMLElement)) return;
      end.style.marginBottom = "";
      if (!missing) return;
      // Content shorter than the box leaves room of its own under it, which scrolls nothing.
      const own = box.getBoundingClientRect().bottom - end.getBoundingClientRect().bottom - Number.parseFloat(getComputedStyle(box).paddingBottom);
      end.style.marginBottom = `${missing + Math.max(0, Math.ceil(own))}px`;
    };
    const nameOf = () => held[0]?.element.getAttribute("data-held-as");
    const renew = () => {
      const [first] = held, name = nameOf();
      if (!first || first.element.isConnected || !name) return;
      const now = box.querySelector(`[data-held-as="${CSS.escape(name)}"]`);
      if (now) held[0] = { element: now, top: first.top };
    };
    const listeners = new AbortController();
    const options = { capture: true, passive: true, signal: listeners.signal };
    box.addEventListener("click", ({ target }) => {
      held = [];
      stand();
      let element = pressed = target instanceof Element ? target.closest("button, a, [role=button]") : null;
      for (; element && element !== box; element = element.parentElement) held.push({ element, top: topOf(element) });
    }, options);
    // The person moved the box: what was pressed is held where they left it, and no more once it is out of sight. A move
    // to where it was put here is no move of theirs, nor is one that comes with another room to scroll: the browser's own.
    box.addEventListener("scroll", ({ target }) => {
      if (target !== box || box.scrollTop === stood.top || box.scrollHeight - box.clientHeight !== stood.room) return;
      stand();
      renew();
      // One with a name is waited for: what stands for it may still be read.
      held = held.filter(({ element }, index) => element.isConnected || index === 0 && nameOf()).map(({ element, top }) => ({ element, top: element.isConnected ? topOf(element) : top }));
      if (held[0] && (held[0].top < 0 || held[0].top >= box.clientHeight)) held = [];
    }, options);
    const resized = new ResizeObserver(() => {
      renew();
      const still = held.find(({ element }) => element.isConnected);
      if (!box.clientHeight) return;
      // Its keeper goes first, and so has nothing left to answer once what was pressed stands.
      readingKeeper(box)?.keep();
      lend(0);
      if (still) {
        box.scrollTop += topOf(still.element) - still.top;
        const missing = Math.round(topOf(still.element) - still.top);
        // What only stands for it now is on screen all the same, with what is over it.
        if (still.element === pressed && missing > 0) {
          lend(missing);
          box.scrollTop += missing;
        }
      }
      stand();
    });
    for (const part of [box, ...box.children]) resized.observe(part);
    return () => { listeners.abort(); resized.disconnect(); lend(0); };
  }, [box]);
}
