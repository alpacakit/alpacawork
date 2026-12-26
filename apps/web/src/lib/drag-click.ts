/**
 * The click the press now ending makes, after it dragged something, presses nothing. That click comes before the next
 * press, so the guard goes with the next press: one taken down by a timer would still stand for it on a busy page, where
 * input already waiting is taken before timers. A click from the keyboard (detail 0) is no drag's.
 */
export function swallowDragClick() {
  const swallow = (event: MouseEvent) => { if (event.detail > 0) { event.preventDefault(); event.stopPropagation(); } };
  addEventListener('click', swallow, true);
  addEventListener('pointerdown', () => removeEventListener('click', swallow, true), { capture: true, once: true });
}
