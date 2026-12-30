import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { swallowDragClick } from '@/lib/drag-click';
import { forgetReading } from '@/lib/keep-reading';
import { letGo } from '@/lib/motion';

/** `room`: what the rows it passes give way by, its height and the gap between rows. */
type Held = { id: string; from: number; to: number; dy: number; room: number };
/** How near the scroller's edge a held row scrolls it on, and by how much each frame. */
const EDGE = 48, STEP = 10;
/** How far the pointer moves before the row is held: short of it, the press is a click on what the handle holds. */
const SLOP = 4;

/** Where a held row lands: past every row whose middle its leading edge has crossed. */
export function landing(boxes: readonly { top: number; height: number }[], from: number, dy: number): number {
  const held = boxes[from]!;
  const top = held.top + dy, bottom = top + held.height;
  let to = from;
  while (dy > 0 && to < boxes.length - 1 && bottom > boxes[to + 1]!.top + boxes[to + 1]!.height / 2) to++;
  while (dy < 0 && to > 0 && top < boxes[to - 1]!.top + boxes[to - 1]!.height / 2) to--;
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
 * scrolls the list, it scrolls on. The list's own children are its rows, and a handle may be a button of its own: a press
 * that moves the row does not click it. The list moves by `useListMotion`, which takes the rows to their places once
 * they are let go. A row moved by key goes by `move`, as a dragged one does.
 */
export function useRowDrag(list: RefObject<HTMLElement | null>, drop: (id: string, to: number) => void) {
  const [held, setHeld] = useState<Held | null>(null);
  const end = useRef<((keep: boolean) => void) | null>(null);
  const latest = useRef(drop);
  latest.current = drop;
  const dropped = useRef<Map<HTMLElement, number> | null>(null);
  useEffect(() => () => end.current?.(false), []);
  // Rows the hand rearranges go where it puts them: the column does not scroll to hold what was read.
  const move = (id: string, to: number) => {
    if (list.current) forgetReading(list.current);
    latest.current(id, to);
  };
  // Let go, the rows are drawn at their places again: the list moves each there from where it was seen.
  useLayoutEffect(() => {
    if (held || !dropped.current) return;
    letGo(dropped.current);
    dropped.current = null;
  }, [held]);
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
    const next = boxes[1], gap = next ? next.top - boxes[0]!.top - boxes[0]!.height : 0;
    let y = startY, frame = 0, lifted = false, now: Held = { id, from, to: from, dy: 0, room: box.height + gap };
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
      const view = scroller.getBoundingClientRect(), rows = root.getBoundingClientRect(), before = scroller.scrollTop;
      // On to the list's own end, so a row taller than what is left of it is seen in its place there.
      if (y < view.top + EDGE && rows.top < view.top) scroller.scrollTop -= STEP;
      else if (y > view.bottom - EDGE && rows.bottom > view.bottom) scroller.scrollTop += STEP;
      if (scroller.scrollTop !== before) place();
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== pointer) return;
      y = event.clientY;
      if (!lifted) {
        if (Math.abs(y - startY) < SLOP) return;
        lifted = true;
        handle.setPointerCapture(pointer);
        frame = requestAnimationFrame(scroll);
      }
      place();
    };
    const onUp = (event: PointerEvent) => { if (event.pointerId === pointer) end.current?.(true); };
    const onCancel = (event: PointerEvent) => { if (event.pointerId === pointer) end.current?.(false); };
    // A finger is held by the part it came down on until the handle takes it: that part's loss is no letting go.
    const onLost = (event: PointerEvent) => { if (event.target === handle) end.current?.(false); };
    // The dialog around the list closes on Escape too: this press only puts the row back.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !lifted) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      end.current?.(false);
    };
    end.current = keep => {
      end.current = null;
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      handle.removeEventListener('lostpointercapture', onLost);
      window.removeEventListener('keydown', onKey, true);
      if (!lifted) return;
      // Measured before a row came or went, its new place says nothing.
      if (root.children.length !== boxes.length) keep = false;
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
      // The click this press ends in, now or once the pointer is let go after Escape.
      swallowDragClick();
      dropped.current = new Map(Array.from(root.children, row => [row as HTMLElement, row.getBoundingClientRect().top]));
      setHeld(null);
      if (keep && now.to !== from) move(id, now.to);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    handle.addEventListener('lostpointercapture', onLost);
    window.addEventListener('keydown', onKey, true);
  };
  /** How many places the row at `index` has given way: -1 up, 1 down. */
  const shift = (index: number) => !held ? 0 : index > held.from && index <= held.to ? -1 : index < held.from && index >= held.to ? 1 : 0;
  return {
    active: !!held,
    move,
    /** The place the row at `index` would take if the held one were let go now. */
    place: (index: number) => held?.from === index ? held.to : index + shift(index),
    handle: (id: string, index: number): { onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void } => ({
      onPointerDown: event => {
        if (event.button === 0 && event.isPrimary) hold(id, index, event.currentTarget, event.pointerId, event.clientY);
      },
    }),
    row: (id: string, index: number): { style?: CSSProperties; 'data-dragged'?: '' } => {
      if (!held) return {};
      if (held.id === id) return { 'data-dragged': '', style: { transform: `translateY(${held.dy}px)` } };
      const style: CSSProperties = { transform: `translateY(${shift(index) * held.room}px)`, transition: 'transform var(--motion-base)' };
      return { style };
    },
  };
}
