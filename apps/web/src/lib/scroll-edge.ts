/**
 * Reflects whether a scroll container has moved past its top edge via its `data-scrolled` DOM attribute,
 * avoiding React state updates and subtree re-renders for purely visual scroll dividers.
 */
export function syncScrolled(box: HTMLElement | null, scrollTop?: number): boolean {
  if (!box) return false;
  const scrolled = (scrollTop ?? box.scrollTop) > 0;
  if (box.hasAttribute("data-scrolled") !== scrolled) box.toggleAttribute("data-scrolled", scrolled);
  return scrolled;
}
