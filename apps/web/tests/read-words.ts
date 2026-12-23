/**
 * The words of an element as they are read: its text without what is drawn for the eye alone: the light's copy of them (components/ui/passing-light.tsx),
 * and words on their way out (components/ui/swap.tsx).
 */
export function readWords(element: Element): string {
  const read = element.cloneNode(true) as Element;
  for (const copy of read.querySelectorAll('[inert]')) copy.remove();
  return read.textContent!;
}
