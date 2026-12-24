import { useEffect, useRef, useState, type ComponentProps, type CSSProperties, type RefObject } from 'react';

type Held = { id: string; from: number; to: number; dy: number; height: number };
/** How near the scroller's edge a held row scrolls it on, and by how much each frame. */
const EDGE = 48, STEP = 10;

/** Where a held row lands: past every row whose middle its leading edge has crossed. */
export function landing(boxes: readonly { top: number; height: number }[], from: number, dy: number): number {
  const held = boxes[from]!;
  const top = held.top + dy, bottom = top + held.height;
  let to = from;
  while (to < boxes.length - 1 && bottom > boxes[to + 1]!.top + boxes[to + 1]!.height / 2) to++;
  while (to > 0 && top < boxes[to - 1]!.top + boxes[to - 1]!.height / 2) to--;
  return to;
}

function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at; at = at.parentElement)
    if (at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  return null;
}

/**
 * Rows moved by dragging their handle, with a mouse, a finger or a pen. The held row follows the pointer while the rows
 * it passes make room; letting go calls `drop` with its new place, and Escape puts it back. Near the edge of what
 * scrolls the list, it scrolls on. The list's own children are its rows.
 */
export function useRowDrag(list: RefObject<HTMLElement | null>, drop: (id: string, to: number) => void) {
  const [held, setHeld] = useState<Held | null>(null);
  const end = useRef<((keep: boolean) => void) | null>(null);
  const latest = useRef(drop);
  latest.current = drop;
  useEffect(() => () => end.current?.(false), []);
  const hold = (id: string, from: number, handle: HTMLElement, pointer: number, startY: number) => {
    const root = list.current;
    if (!root || end.current) return;
    const top = root.getBoundingClientRect().top;
    const boxes = Array.from(root.children, row => {
      const box = row.getBoundingClientRect();
      return { top: box.top - top, height: box.height };
    });
    const last = boxes.at(-1)!, box = boxes[from]!;
    const scroller = scrollerOf(root);
    let y = startY, frame = 0, now: Held = { id, from, to: from, dy: 0, height: box.height };
    const place = () => {
      // Measured from the list, so scrolling under a still pointer moves the row as well. It stays within the list.
      const moved = y - root.getBoundingClientRect().top - (startY - top);
      const dy = Math.min(Math.max(moved, -box.top), last.top + last.height - box.height - box.top);
      now = { ...now, dy, to: landing(boxes, from, dy) };
      setHeld(now);
    };
    const scroll = () => {
      frame = requestAnimationFrame(scroll);
      if (!scroller) return;
      const view = scroller.getBoundingClientRect(), before = scroller.scrollTop;
      if (y < view.top + EDGE && now.dy > -box.top) scroller.scrollTop -= STEP;
      else if (y > view.bottom - EDGE && now.dy < last.top + last.height - box.height - box.top) scroller.scrollTop += STEP;
      if (scroller.scrollTop !== before) place();
    };
    const onMove = (event: PointerEvent) => { if (event.pointerId === pointer) { y = event.clientY; place(); } };
    const onUp = (event: PointerEvent) => { if (event.pointerId === pointer) end.current?.(true); };
    const onLost = () => end.current?.(false);
    // The dialog around the list closes on Escape too: this press only puts the row back.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      end.current?.(false);
    };
    end.current = keep => {
      end.current = null;
      cancelAnimationFrame(frame);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('lostpointercapture', onLost);
      window.removeEventListener('keydown', onKey, true);
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
      setHeld(null);
      if (keep && now.to !== from) latest.current(id, now.to);
    };
    handle.setPointerCapture(pointer);
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('lostpointercapture', onLost);
    window.addEventListener('keydown', onKey, true);
    frame = requestAnimationFrame(scroll);
    setHeld(now);
  };
  /** How many places the row at `index` has given way: -1 up, 1 down. */
  const shift = (index: number) => !held ? 0 : index > held.from && index <= held.to ? -1 : index < held.from && index >= held.to ? 1 : 0;
  return {
    active: !!held,
    /** The place the row at `index` would take if the held one were let go now. */
    place: (index: number) => held?.from === index ? held.to : index + shift(index),
    handle: (id: string, index: number): ComponentProps<'button'> => ({
      onPointerDown: event => {
        if (event.button === 0 && event.isPrimary) hold(id, index, event.currentTarget, event.pointerId, event.clientY);
      },
    }),
    row: (id: string, index: number): ComponentProps<'li'> & { 'data-dragged'?: '' } => {
      if (!held) return {};
      if (held.id === id) return { 'data-dragged': '', style: { transform: `translateY(${held.dy}px)` } };
      const style: CSSProperties = { transform: `translateY(${shift(index) * held.height}px)`, transition: 'transform var(--motion-base)' };
      return { style };
    },
  };
}
