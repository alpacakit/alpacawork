const PLACEHOLDER = "[data-diff-placeholder]";

function elementOf(node: Node | null): Element | null {
  return node instanceof Element ? node : node?.parentElement ?? null;
}

function matches(text: string, query: string) {
  const literal = query.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&");
  return text.matchAll(new RegExp(literal, "giu"));
}

/** Capture the browser's match before React replaces the placeholder text node. */
export function readDiffSelection(container: HTMLElement, selection: Selection) {
  const range = selection.getRangeAt(0);
  const placeholder = elementOf(range.startContainer)?.closest(PLACEHOLDER);
  const section = placeholder?.parentElement;
  const key = section?.getAttribute("data-diff-section");
  if (!placeholder || !section || key == null || section.parentElement !== container ||
    !placeholder.contains(range.endContainer)) return null;
  const text = selection.toString();
  if (!text) return null;

  const prefixRange = range.cloneRange();
  prefixRange.selectNodeContents(placeholder);
  prefixRange.setEnd(range.startContainer, range.startOffset);
  const prefix = prefixRange.toString();
  return {
    key, section, text,
    lineIndex: (prefix.match(/\n/g) ?? []).length,
    lineOffset: prefix.length - prefix.lastIndexOf("\n") - 1,
    occurrence: Array.from(matches(prefix, text)).length,
  };
}

type DiffSelection = NonNullable<ReturnType<typeof readDiffSelection>>;

/** Flatten selectable text, keeping each DOM node's offset so matches can span painted tokens. */
function selectableText(root: Element) {
  const nodes: { node: Node; start: number; end: number }[] = [];
  let text = "";
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.nodeValue || node.parentElement?.closest(".select-none")) continue;
    const start = text.length;
    text += node.nodeValue;
    nodes.push({ node, start, end: text.length });
  }
  return {
    text,
    range(index: number, length: number) {
      const end = index + length;
      const first = nodes.find(node => node.end > index)!;
      const last = nodes.find(node => node.end >= end)!;
      const range = root.ownerDocument.createRange();
      range.setStart(first.node, index - first.start);
      range.setEnd(last.node, end - last.start);
      return range;
    },
  };
}

export function diffSelectionRange(body: Element, match: DiffSelection) {
  const row = body.querySelectorAll(":scope > [data-line-rows] > [data-line]")[match.lineIndex];
  if (row) {
    const content = selectableText(row);
    const atOffset = content.text.slice(match.lineOffset, match.lineOffset + match.text.length);
    const index = matches(atOffset, match.text).next().done
      ? matches(content.text, match.text).next().value?.index : match.lineOffset;
    if (index !== undefined) return content.range(index, match.text.length);
  }

  // Split, prose, and raw views may reorder or omit lines from the patch.
  const content = selectableText(body);
  const occurrences = Array.from(matches(content.text, match.text));
  const found = occurrences[match.occurrence] ?? occurrences[0];
  if (found) return content.range(found.index, found[0].length);
}

export function scrollDiffSelection(range: Range, root: HTMLElement | null, center = false) {
  const element = elementOf(range.commonAncestorContainer);
  if (!element) return;
  const document = element.ownerDocument;
  const top = root?.getBoundingClientRect().top ?? 0;
  const height = (root ?? document.documentElement).clientHeight;
  const bounds = () => range.getBoundingClientRect();
  const inView = ({ top: start, bottom: end }: DOMRect) => start >= top && end <= top + height;
  if (!center && inView(bounds())) return;

  (element.closest("[data-line]") ?? element).scrollIntoView({ block: "center" });
  // A raw patch can keep every line in one large preformatted element.
  const match = bounds();
  const scroller = root ?? document.scrollingElement;
  if (scroller && !inView(match)) scroller.scrollTop += (match.top + match.bottom - height) / 2 - top;
}
