const RING_MS = 1600;
let ring: { target: HTMLElement; timer: number } | null = null;

/** Rings `target` for a moment (`data-asked`): a press led here, and here is what it waits for. One at a time; asked again, it starts over. */
export function ringAsked(target: HTMLElement) {
  if (ring) { clearTimeout(ring.timer); delete ring.target.dataset.asked; void ring.target.offsetWidth; }
  target.dataset.asked = "";
  ring = { target, timer: window.setTimeout(() => { delete target.dataset.asked; ring = null; }, RING_MS) };
}
