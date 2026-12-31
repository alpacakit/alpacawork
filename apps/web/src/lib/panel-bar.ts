import { watchLayerHeight } from "./scroll-away";

const barsOf = new WeakMap<Element, Map<Element, number>>();
const BODY = "[data-panel-body]";

/** How high the bars stand together over what `body` scrolls. */
export const barsHeight = (body: Element) => [...barsOf.get(body)?.values() ?? []].reduce((sum, height) => sum + height, 0);

/**
 * A ref for a bar over what scrolls (`data-panel-bar`). In a phone's panel it leaves and comes back with the panel's
 * header, over a text that never moves: the body it stands in keeps the room of all its bars (`--phone-panel-bars-h`).
 */
export function panelBar(bar: HTMLElement | null): (() => void) | undefined {
  const body = bar?.closest<HTMLElement>(BODY);
  if (!bar || !body) return;
  const bars = barsOf.get(body) ?? new Map<Element, number>();
  barsOf.set(body, bars);
  const write = () => body.style.setProperty("--phone-panel-bars-h", `${barsHeight(body)}px`);
  const stop = watchLayerHeight(bar, (height) => { bars.set(bar, height); write(); });
  return () => { stop(); bars.delete(bar); write(); };
}
