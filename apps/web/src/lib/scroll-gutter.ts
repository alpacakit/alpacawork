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
 *
 * A part laid out at the time without room for a bar (one that pads itself instead) says nothing, to itself or to the
 * page: its 0px would restyle the whole page, and the next part's measurement would restyle it back.
 */
export function measureScrollGutter(box: HTMLElement | null): (() => void) | undefined {
  if (!box) return;
  const write = () => {
    if (!box.offsetWidth) return;
    const style = getComputedStyle(box);
    // Compared with `auto`, so that a browser without the property measures every part.
    if (style.scrollbarGutter === "auto") { box.style.removeProperty("--scroll-gutter"); return; }
    const width = `${box.offsetWidth - box.clientWidth}px`;
    const thin = style.scrollbarWidth === "thin";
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
