/**
 * Writes the width a scroller's bar takes from its content (`--scroll-gutter`) on the scroller, so its CSS can take that
 * room out of its own side padding and keep the content's edge where it stands without a bar. A bar that lies over the
 * content takes none.
 */
export function measureScrollGutter(box: HTMLElement | null): void {
  box?.style.setProperty("--scroll-gutter", `${box.offsetWidth - box.clientWidth}px`);
}
