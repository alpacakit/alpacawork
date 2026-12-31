import { useLayoutEffect } from "react";
import { readingKeeper } from "./keep-reading";
import { standAt } from "./scroll-away";

/** Names what a button stands for, where another may stand for the same once the content is laid out anew. */
export const heldAs = (name: string) => ({ "data-held-as": name });

/**
 * What was pressed last in the scroll box stands where it was in it while its content is laid out anew: a tab opened
 * beside it, or closed again, changes the box's width, and so the height of all that is above what was pressed. A part
 * drawn anew for the width takes what was pressed with it: what stands for the same now (`heldAs`) takes its place, and
 * without one the nearest of what it stood in is held instead. Where the content ends too soon to be scrolled that far,
 * the box lends the room missing under it, for as long as what was pressed is held there. In a column whose
 * reading is kept (`keepReading`), what was pressed is held before what is read first. Content that grows in the same
 * width (more rows shown over it) takes what was pressed with it, and it is held from where it then stands.
 * What stands at the top of a phone's panel stays there by itself, under a header that comes and goes: it is not held.
 */
export function useHeldPress(box: HTMLElement | null) {
  useLayoutEffect(() => {
    if (!box || typeof ResizeObserver === "undefined") return;
    // Each with the place it is held at, and the one it was last drawn at: there is not always room for the two to be one.
    let held: { element: Element; top: number; drawn: number }[] = [];
    // Where the box was scrolled to as its content was last answered or moved by the person, and how far it could be.
    let stood = { top: 0, room: 0 };
    const stand = () => { stood = { top: box.scrollTop, room: box.scrollHeight - box.clientHeight }; };
    // The width last answered, and whether what was pressed is being held: from a new width until the next press or move
    // by the person, as the content may be drawn anew for it later on.
    let width = box.clientWidth, holding = false;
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
    const renew = () => {
      const [first] = held, name = first?.element.getAttribute("data-held-as");
      if (!first || first.element.isConnected || !name) return;
      const now = box.querySelector(`[data-held-as="${CSS.escape(name)}"]`);
      if (now) held[0] = { element: now, top: first.top, drawn: topOf(now) };
    };
    /** Holds each as much further as it has gone since it was drawn last. */
    const follow = () => {
      held = held.map(each => {
        if (!each.element.isConnected) return each;
        const drawn = topOf(each.element);
        return { ...each, top: each.top + drawn - each.drawn, drawn };
      });
    };
    const listeners = new AbortController();
    const options = { capture: true, passive: true, signal: listeners.signal };
    box.addEventListener("click", ({ target }) => {
      held = [];
      holding = false;
      stand();
      let element = pressed = target instanceof Element ? target.closest("button, a, [role=button]") : null;
      for (; element && element !== box; element = element.parentElement) {
        const top = topOf(element);
        held.push({ element, top, drawn: top });
      }
    }, options);
    // The person moved the box: what was pressed is held as much further, and no more once it is out of sight. A move to
    // where it was put here is no move of theirs, nor is one that comes with another room to scroll: the browser's own.
    box.addEventListener("scroll", ({ target }) => {
      if (target !== box || box.scrollTop === stood.top || box.scrollHeight - box.clientHeight !== stood.room) return;
      stand();
      holding = false;
      renew();
      follow();
      if (held[0] && (held[0].drawn < 0 || held[0].drawn >= box.clientHeight)) held = [];
    }, options);
    const resized = new ResizeObserver(() => {
      if (!box.clientHeight) return;
      renew();
      // With fewer rows over what was pressed, what was read there is gone, and what was pressed is what is left to hold.
      const [first] = held;
      if (box.clientWidth !== width || first?.element.isConnected && topOf(first.element) + box.scrollTop < Math.floor(first.drawn + stood.top)) holding = true;
      width = box.clientWidth;
      if (holding) {
        // Its keeper goes first, and so has nothing left to answer once what was pressed stands.
        readingKeeper(box)?.keep();
        lend(0);
        const still = held.find(({ element }) => element.isConnected);
        if (still && !still.element.closest("[data-phone-panel] [data-panel-sticky]")) {
          const stay = () => standAt(box, still.element, box.getBoundingClientRect().top + still.top);
          stay();
          const missing = Math.round(topOf(still.element) - still.top);
          // What only stands for it now is on screen all the same, with what is over it.
          if (still.element === pressed && missing > 0) {
            lend(missing);
            stay();
          }
        }
        held = held.map(each => each.element.isConnected ? { ...each, drawn: topOf(each.element) } : each);
      } else follow();
      stand();
    });
    for (const part of [box, ...box.children]) resized.observe(part);
    return () => { listeners.abort(); resized.disconnect(); lend(0); };
  }, [box]);
}
