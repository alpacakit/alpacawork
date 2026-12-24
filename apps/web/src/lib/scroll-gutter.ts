import { sizeObserver } from "@/lib/surface";

/**
 * A ref for a `scroll-gutter` part: writes the width its bar takes from its content (`--scroll-gutter`) on it, so the
 * utility can take that room out of the end padding and keep the content's edge where it stands without a bar. A bar
 * that lies over the content takes none. Measured again when the box changes size, as a part mounted out of sight has
 * no width to measure yet.
 *
 * Every thin bar is as wide, so a thin one's width also goes on the page (`--thin-gutter`): what stands outside a
 * scroller but on the line its rows end on (a head, the composer) takes it from there, and a `scroll-gutter` part starts
 * from it (styles/layout.css). Writing the width a part already has restyles nothing under it; a new one restyles all of
 * it, so everything is read before anything is written.
 */
export function measureScrollGutter(box: HTMLElement | null): (() => void) | undefined {
  if (!box) return;
  const write = () => {
    if (!box.offsetWidth) return;
    const width = `${box.offsetWidth - box.clientWidth}px`;
    const thin = getComputedStyle(box).scrollbarWidth === "thin";
    box.style.setProperty("--scroll-gutter", width);
    const page = box.ownerDocument.documentElement.style;
    if (thin && page.getPropertyValue("--thin-gutter") !== width) page.setProperty("--thin-gutter", width);
  };
  write();
  const sizes = sizeObserver(box, write);
  // The border box: the padding this sets changes the content box, which would report itself again.
  sizes.observe(box, { box: "border-box" });
  return () => sizes.disconnect();
}
