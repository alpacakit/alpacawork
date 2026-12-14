import { documentSchema, emptyDocument, type Document, type Inline } from './document';
import {
  EMPTY_PLACEHOLDER_CLASS,
  createLabelSlot,
  labelAccessibleText,
  type DraftHintPlacement,
} from './editor-surface';

const ZERO_WIDTH = /\u200B/g;

/**
 * Single owner binding each shell `<img data-label-slot>` element to its canonical label atom.
 * Keeping this on the DOM element via WeakMap means browser Undo (`Ctrl+Z`) that restores a previously
 * deleted slot element automatically restores its label identity and face without leaking detached nodes.
 */
const slotAtoms = new WeakMap<HTMLImageElement, { id: number; node: Inline }>();

export function bindSlotAtom(slot: HTMLImageElement, id: number, node: Inline): void {
  slotAtoms.set(slot, { id, node });
}

function cleanText(raw: string): string {
  return raw.replace(ZERO_WIDTH, '');
}

function cleanPrefixLength(raw: string, offset: number): number {
  return cleanText(raw.slice(0, Math.max(0, Math.min(offset, raw.length)))).length;
}

export type ShellAtom = {
  id: number;
  /** ProseMirror-compatible document position (paragraph 0 opens at 1; +2 between paragraphs; text adds length; atoms/breaks add 1). */
  pos: number;
  node: Inline;
};

export function isAtomInline(node: Inline): boolean {
  return node.type !== 'text' && node.type !== 'hardBreak';
}

/** Extracts all inline atoms from a canonical document together with their exact ProseMirror document positions. */
export function extractShellAtoms(doc: Document, allocId: () => number): ShellAtom[] {
  const atoms: ShellAtom[] = [];
  let pos = 1;
  for (let pIndex = 0; pIndex < doc.content.length; pIndex++) {
    if (pIndex > 0) pos += 2;
    for (const node of doc.content[pIndex]!.content ?? []) {
      if (isAtomInline(node)) {
        atoms.push({ id: allocId(), pos, node });
      }
      pos += node.type === 'text' ? node.text.length : 1;
    }
  }
  return atoms;
}

/** Removes the single inline node at the given canonical ProseMirror document position. */
export function removeInlineAtPos(doc: Document, targetPos: number): Document {
  let pos = 1;
  let changed = false;
  const content = doc.content.map((paragraph, pIndex) => {
    if (pIndex > 0) pos += 2;
    const items = paragraph.content;
    if (!items?.length) return paragraph;
    const kept: Inline[] = [];
    for (const node of items) {
      const size = node.type === 'text' ? node.text.length : 1;
      if (pos === targetPos && isAtomInline(node)) {
        changed = true;
      } else {
        kept.push(node);
      }
      pos += size;
    }
    if (!changed) return paragraph;
    return kept.length ? { type: 'paragraph' as const, content: kept } : { type: 'paragraph' as const };
  });
  return changed ? { type: 'doc', content } : doc;
}

/**
 * The single owner of the lightweight shell's imperative `contentEditable` DOM.
 * React never owns any child nodes inside `root`, so browser mutations (`Ctrl+A`, `Delete`, IME, paste)
 * can never conflict with React reconciliation when external draft updates arrive.
 */
export function renderShellDom(
  root: HTMLElement,
  doc: Document,
  options: {
    placeholder: string;
    hint: DraftHintPlacement;
    atoms: readonly ShellAtom[];
    slotMap: Map<number, HTMLImageElement>;
  },
): void {
  const ownerDoc = root.ownerDocument;
  const { placeholder, hint, atoms, slotMap } = options;
  slotMap.clear();
  let atomIndex = 0;
  let pos = 1;
  const fragment = ownerDoc.createDocumentFragment();

  for (let pIndex = 0; pIndex < doc.content.length; pIndex++) {
    if (pIndex > 0) pos += 2;
    const paragraph = doc.content[pIndex]!;
    const p = ownerDoc.createElement('p');
    const items = paragraph.content ?? [];
    if (pIndex === 0 && hint.kind === 'empty') {
      p.dataset.placeholder = placeholder;
      p.className = EMPTY_PLACEHOLDER_CLASS;
    }

    for (const node of items) {
      if (node.type === 'text') {
        p.append(ownerDoc.createTextNode(node.text));
        pos += node.text.length;
      } else if (node.type === 'hardBreak') {
        const br = ownerDoc.createElement('br');
        br.dataset.shellBreak = '';
        p.append(br);
        pos += 1;
      } else {
        const atom = atoms[atomIndex++];
        const slot = createLabelSlot(ownerDoc, node.type, labelAccessibleText(node));
        if (atom) {
          bindSlotAtom(slot, atom.id, atom.node);
          slotMap.set(atom.id, slot);
        }
        if (hint.kind === 'afterLabel' && hint.pos === pos) {
          slot.dataset.draftHint = placeholder;
        }
        p.append(slot);
        pos += 1;
      }
    }

    // Match ProseMirror's trailing break rule: empty paragraphs and paragraphs ending with a hardBreak
    // need a single trailing caret-holder `<br>` so the browser can place the caret on that line.
    const last = items.at(-1);
    if (!items.length || last?.type === 'hardBreak') {
      const trailing = ownerDoc.createElement('br');
      trailing.dataset.shellTrailing = '';
      p.append(trailing);
    }

    fragment.append(p);
  }

  root.replaceChildren(fragment);
}

type BlockToken =
  | { kind: 'inline'; node: Inline; atomId?: number; slot?: HTMLImageElement }
  | { kind: 'browserBreak' };

/**
 * Projects the lightweight pre-activation contentEditable DOM and its browser Selection into the canonical
 * coordinator Document, surviving atoms with live document positions, live slot elements, and the corresponding
 * ProseMirror caret offset. Returns `doc: null` when the DOM fails `documentSchema` validation so callers preserve
 * the previous canonical draft.
 */
export function readShellDocument(
  root: HTMLElement,
  selection: Selection | null,
): { doc: Document | null; caret: number | null; survivingAtoms: ShellAtom[]; slots: Map<number, HTMLImageElement> } {
  const anchorNode = selection?.anchorNode && root.contains(selection.anchorNode) ? selection.anchorNode : null;
  const anchorOffset = selection?.anchorOffset ?? 0;

  type PendingBlock = { tokens: BlockToken[]; endedWithSentinel: boolean };
  const blocks: PendingBlock[] = [];
  let current: PendingBlock | null = null;
  type CaretTokenRef = { blockIndex: number; tokenIndex: number; textOffset: number };
  const caretRef: { current: CaretTokenRef | null } = { current: null };

  const ensureBlock = (): PendingBlock => {
    if (current !== null) return current;
    current = { tokens: [], endedWithSentinel: false };
    blocks.push(current);
    return current;
  };

  const recordCaret = (block: PendingBlock, textOffset = 0) => {
    if (caretRef.current !== null) return;
    caretRef.current = {
      blockIndex: blocks.indexOf(block),
      tokenIndex: block.tokens.length,
      textOffset,
    };
  };

  const pushTextWithBreaks = (block: PendingBlock, raw: string, isAnchor: boolean) => {
    const cleaned = cleanText(raw);
    const caretInClean = isAnchor ? cleanPrefixLength(raw, anchorOffset) : -1;
    if (!cleaned.length) {
      if (isAnchor) recordCaret(block, 0);
      return;
    }
    let cursor = 0;
    const parts = cleaned.split('\n');
    for (let p = 0; p < parts.length; p++) {
      const seg = parts[p]!;
      if (isAnchor && caretRef.current === null && caretInClean <= cursor + seg.length) {
        if (seg.length) {
          recordCaret(block, caretInClean - cursor);
        } else {
          recordCaret(block, 0);
        }
      }
      if (seg.length) {
        block.tokens.push({ kind: 'inline', node: { type: 'text', text: seg } });
        block.endedWithSentinel = false;
      }
      cursor += seg.length;
      if (p < parts.length - 1) {
        // A literal `\n` in a contentEditable text node (from `white-space: break-spaces`) is a browser break.
        block.tokens.push({ kind: 'browserBreak' });
        block.endedWithSentinel = false;
        cursor += 1;
      }
    }
    if (isAnchor && caretRef.current === null) {
      recordCaret(block, 0);
    }
  };

  const walkChildren = (parent: Node, topLevel: boolean) => {
    const children = [...parent.childNodes];
    for (let i = 0; i < children.length; i++) {
      if (parent === anchorNode && i === anchorOffset && caretRef.current === null) {
        recordCaret(ensureBlock(), 0);
      }
      const child = children[i]!;
      if (child.nodeType === 3) {
        pushTextWithBreaks(ensureBlock(), child.textContent ?? '', child === anchorNode);
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child as HTMLElement;

      if (el.tagName === 'P' || el.tagName === 'DIV') {
        current = null;
        ensureBlock();
        walkChildren(el, false);
        current = null;
        continue;
      }

      if (el.tagName === 'IMG' && el.hasAttribute('data-label-slot')) {
        const block = ensureBlock();
        const slotEl = el as HTMLImageElement;
        const bound = slotAtoms.get(slotEl);
        if (bound) {
          if (anchorNode && (el === anchorNode || el.contains(anchorNode)) && caretRef.current === null) {
            // Caret on or inside the atom maps right after it.
            block.tokens.push({ kind: 'inline', node: bound.node, atomId: bound.id, slot: slotEl });
            block.endedWithSentinel = false;
            recordCaret(block, 0);
            continue;
          }
          block.tokens.push({ kind: 'inline', node: bound.node, atomId: bound.id, slot: slotEl });
          block.endedWithSentinel = false;
        }
        continue;
      }

      if (el.tagName === 'BR') {
        const block = ensureBlock();
        if (el.hasAttribute('data-shell-trailing')) {
          block.endedWithSentinel = true;
        } else if (el.hasAttribute('data-shell-break')) {
          block.tokens.push({ kind: 'inline', node: { type: 'hardBreak' } });
          block.endedWithSentinel = false;
        } else {
          block.tokens.push({ kind: 'browserBreak' });
          block.endedWithSentinel = false;
        }
        continue;
      }

      walkChildren(el, topLevel);
    }
    if (parent === anchorNode && anchorOffset >= children.length && caretRef.current === null) {
      recordCaret(ensureBlock(), 0);
    }
  };

  walkChildren(root, true);

  const caretTokenRef = caretRef.current;

  if (!blocks.length) {
    return { doc: emptyDocument(), caret: caretTokenRef ? 1 : null, survivingAtoms: [], slots: new Map() };
  }

  // Build final paragraphs, stripping at most one browser-inserted trailing caret-holder break per block
  // when our own `<br data-shell-trailing>` was not already serving as the block's trailing sentinel.
  const paragraphs: Inline[][] = [];
  const survivingAtoms: ShellAtom[] = [];
  const slots = new Map<number, HTMLImageElement>();
  let pos = 1;
  let caret: number | null = null;

  for (let bIndex = 0; bIndex < blocks.length; bIndex++) {
    if (bIndex > 0) pos += 2;
    const block = blocks[bIndex]!;
    const tokens = block.tokens;
    const effectiveLen =
      !block.endedWithSentinel && tokens.length > 0 && tokens[tokens.length - 1]!.kind === 'browserBreak'
        ? tokens.length - 1
        : tokens.length;

    const items: Inline[] = [];
    for (let tIndex = 0; tIndex < effectiveLen; tIndex++) {
      if (caretTokenRef && caretTokenRef.blockIndex === bIndex && caretTokenRef.tokenIndex === tIndex && caret === null) {
        caret = pos + caretTokenRef.textOffset;
      }
      const token = tokens[tIndex]!;
      const node: Inline = token.kind === 'browserBreak' ? { type: 'hardBreak' } : token.node;
      if (token.kind === 'inline' && token.atomId !== undefined) {
        survivingAtoms.push({ id: token.atomId, pos, node });
        if (token.slot) slots.set(token.atomId, token.slot);
      }
      const prev = items.at(-1);
      if (node.type === 'text' && prev?.type === 'text' && !prev.marks && !node.marks) {
        prev.text += node.text;
      } else {
        items.push(node);
      }
      pos += node.type === 'text' ? node.text.length : 1;
    }

    if (caretTokenRef && caretTokenRef.blockIndex === bIndex && caretTokenRef.tokenIndex >= effectiveLen && caret === null) {
      caret = pos;
    }
    paragraphs.push(items);
  }

  const candidate = {
    type: 'doc' as const,
    content: paragraphs.map(items => (items.length ? { type: 'paragraph' as const, content: items } : { type: 'paragraph' as const })),
  };
  const parsed = documentSchema.safeParse(candidate);
  if (!parsed.success) {
    return { doc: null, caret, survivingAtoms, slots };
  }
  return { doc: parsed.data, caret, survivingAtoms, slots };
}
