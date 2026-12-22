/** The words of an element as they are read: its text without the light's copy of them (components/ui/passing-light.tsx). */
export function readWords(element: Element): string {
  const read = element.cloneNode(true) as Element;
  for (const copy of read.querySelectorAll('[data-passing-light]')) copy.remove();
  return read.textContent!;
}
