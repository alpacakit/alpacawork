import { documentSchema, emptyDocument, type Document, type Inline } from './document';

const ZERO_WIDTH = /\u200B/g;

function cleanText(raw: string): string {
  return raw.replace(ZERO_WIDTH, '');
}

function cleanPrefixLength(raw: string, offset: number): number {
  return cleanText(raw.slice(0, Math.max(0, Math.min(offset, raw.length)))).length;
}

/**
 * Projects the lightweight pre-activation contentEditable DOM and its browser Selection into the canonical
 * coordinator Document and the corresponding ProseMirror caret position.
 */
export function readShellDocument(
  root: HTMLElement,
  atoms: readonly Inline[],
  selection: Selection | null,
): { doc: Document; caret: number | null } {
  const anchorNode = selection?.anchorNode && root.contains(selection.anchorNode) ? selection.anchorNode : null;
  const anchorOffset = selection?.anchorOffset ?? 0;

  const paragraphs: Inline[][] = [];
  let current: Inline[] | null = null;
  // ProseMirror position: opening of first paragraph is 1; each subsequent paragraph adds 2 (close + open).
  let pos = 1;
  let caret: number | null = null;

  const ensureParagraph = () => {
    if (current !== null) return;
    if (paragraphs.length > 0) pos += 2;
    current = [];
    paragraphs.push(current);
  };

  const pushInline = (node: Inline) => {
    ensureParagraph();
    const prev = current!.at(-1);
    if (node.type === 'text' && prev?.type === 'text' && !prev.marks && !node.marks) {
      prev.text += node.text;
    } else {
      current!.push(node);
    }
    pos += node.type === 'text' ? node.text.length : 1;
  };

  const walkBlockChildren = (parent: Node) => {
    const children = [...parent.childNodes];
    for (let i = 0; i < children.length; i++) {
      if (parent === anchorNode && i === anchorOffset && caret === null) {
        ensureParagraph();
        caret = pos;
      }
      const child = children[i]!;
      if (child.nodeType === 3) {
        const raw = child.textContent ?? '';
        const text = cleanText(raw);
        if (child === anchorNode && caret === null) {
          ensureParagraph();
          caret = pos + cleanPrefixLength(raw, anchorOffset);
        }
        if (text) pushInline({ type: 'text', text });
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child as HTMLElement;
      if (el.hasAttribute('data-shell-hint')) continue;
      if (el.hasAttribute('data-shell-atom')) {
        const index = Number(el.getAttribute('data-shell-atom'));
        const atom = atoms[index];
        if (atom) {
          if (anchorNode && el.contains(anchorNode) && caret === null) {
            ensureParagraph();
            caret = pos + 1;
          }
          pushInline(atom);
        }
        continue;
      }
      if (el.tagName === 'BR') {
        if (el.hasAttribute('data-shell-sentinel')) continue;
        // A trailing browser <br> at the end of an otherwise empty or line-terminated block is a placeholder, not a hardBreak.
        const trailingOnly = i === children.length - 1;
        if (!trailingOnly) pushInline({ type: 'hardBreak' });
        continue;
      }
      if (el.tagName === 'P' || el.tagName === 'DIV') {
        current = null;
        ensureParagraph();
        walkBlockChildren(el);
        current = null;
        continue;
      }
      walkBlockChildren(el);
    }
    if (parent === anchorNode && anchorOffset >= children.length && caret === null) {
      ensureParagraph();
      caret = pos;
    }
  };

  const topChildren = [...root.childNodes];
  for (let i = 0; i < topChildren.length; i++) {
    if (root === anchorNode && i === anchorOffset && caret === null) {
      ensureParagraph();
      caret = pos;
    }
    const child = topChildren[i]!;
    if (child.nodeType === 1 && ((child as HTMLElement).tagName === 'P' || (child as HTMLElement).tagName === 'DIV')) {
      current = null;
      ensureParagraph();
      walkBlockChildren(child);
      current = null;
    } else if (child.nodeType === 3) {
      const raw = child.textContent ?? '';
      const text = cleanText(raw);
      if (child === anchorNode && caret === null) {
        ensureParagraph();
        caret = pos + cleanPrefixLength(raw, anchorOffset);
      }
      if (text) pushInline({ type: 'text', text });
    } else if (child.nodeType === 1) {
      const el = child as HTMLElement;
      if (el.hasAttribute('data-shell-hint')) continue;
      if (el.hasAttribute('data-shell-atom')) {
        const atom = atoms[Number(el.getAttribute('data-shell-atom'))];
        if (atom) pushInline(atom);
      } else if (el.tagName === 'BR' && !el.hasAttribute('data-shell-sentinel')) {
        pushInline({ type: 'hardBreak' });
      } else {
        walkBlockChildren(el);
      }
    }
  }
  if (root === anchorNode && anchorOffset >= topChildren.length && caret === null) {
    ensureParagraph();
    caret = pos;
  }

  if (!paragraphs.length) return { doc: emptyDocument(), caret };
  const candidate = {
    type: 'doc' as const,
    content: paragraphs.map(items => items.length ? { type: 'paragraph' as const, content: items } : { type: 'paragraph' as const }),
  };
  const parsed = documentSchema.safeParse(candidate);
  return { doc: parsed.success ? parsed.data : emptyDocument(), caret };
}
