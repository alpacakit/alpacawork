import { PASTE_AS_FILE_CHARACTERS } from '@/domain/attachments';
import { hasCoarsePointer } from '@/lib/input-capabilities';
import { hasInlineContent, type Document, type Inline } from './document';
import { formatTask } from './wire';

/** Height threshold above which the composer offers its expand toggle. */
export const EDITOR_LONG_HEIGHT_PX = 112;

/** Inline label types that can anchor the inline draft placeholder hint when no words have been typed yet. */
export const INLINE_HINT_LABEL_TYPES: ReadonlySet<string> = new Set(['taskLabel', 'replyLabel', 'automationLabel']);

/**
 * Shared layout and surface classes owned in one place for both the lightweight pre-activation shell
 * and the Tiptap LabelEditor.
 */
export const EDITOR_FRAME_CLASS = 'relative flex min-h-0 min-w-0 flex-col [&_p]:m-0';
export const EDITOR_SCROLL_CLASS = 'grid min-h-(--control) min-w-0 overflow-y-auto text-base';
// The words start where the tool row's first mark does (inputTool's 32px or a finger's 44px, in the row's 8px), so what is
// written and the attach button under it share one left edge; above them the frame keeps about as much as at their side.
export const EDITOR_INPUT_CLASS = 'min-h-(--control) px-4 pt-3 pb-1 text-base outline-none narrow:px-5.5 narrow:pt-4 pointer-coarse:px-5.5 pointer-coarse:pt-4';
export const LABEL_LAYER_CLASS = 'pointer-events-none col-start-1 row-start-1 grid min-h-0 min-w-0 [contain:size]';
// Decorative label faces pass pointer events through to the writing surface; only interactive controls take them.
export const LABEL_FACE_CLASS = 'relative col-start-1 row-start-1 self-start justify-self-start w-max max-w-(--label-room) pointer-events-none [&_button]:pointer-events-auto [&_a]:pointer-events-auto';
export const LABEL_SLOT_CLASS = 'inline-block max-w-none border-0 p-0 outline-none';
export const DRAFT_HINT_CLASS = 'relative col-start-1 row-start-1 self-start justify-self-start pointer-events-none truncate text-soft';
// One line, cut with "…" where the input is narrower than it (a 320px phone): drawn out of the flow, it never
// pushes the caret nor wraps under the tools.
export const EMPTY_PLACEHOLDER_CLASS = 'relative before:pointer-events-none before:absolute before:inset-x-0 before:truncate before:text-soft before:content-[attr(data-placeholder)]';

// A real transparent image avoids the browser's missing-image frame. Its alt is empty so native IME offsets see
// one object replacement character, just as ProseMirror sees one atom, rather than the label's display text.
export const TRANSPARENT_SLOT_SRC = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/**
 * Whether Enter breaks the line here, and the send's hint says so. Pointer precision is a conservative proxy, not
 * keyboard detection: a coarse iPad with an external keyboard keeps Enter for line breaks; its explicit Cmd/Ctrl+Enter
 * shortcut still sends.
 */
export const enterBreaksLine = (): boolean => hasCoarsePointer();

export const inputHintTitleKey = (): 'ui:input.touchEnterHint' | 'ui:input.enterHint' =>
  enterBreaksLine() ? 'ui:input.touchEnterHint' : 'ui:input.enterHint';

export type EnterAction = 'none' | 'choose' | 'send';

/** Single owner of deciding what an Enter keydown does across both the lightweight shell and LabelEditor. */
export function resolveEnterAction(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey'>,
  composingNow: boolean,
  choosingFromMenu = false,
): EnterAction {
  if (event.key !== 'Enter' || composingNow || event.shiftKey) return 'none';
  const shortcut = event.metaKey || event.ctrlKey;
  if (!shortcut && choosingFromMenu) return 'choose';
  if (!shortcut && enterBreaksLine()) return 'none';
  return 'send';
}

/** Files, and a text long enough to be kept whole, belong to CoordinatorInput's attachment paste handler alone. */
export function isAttachmentPaste(data: DataTransfer, attaching: boolean): boolean {
  return data.files.length > 0 || (attaching && [...data.getData('text/plain')].length > PASTE_AS_FILE_CHARACTERS);
}

/**
 * Ten lines, or most of the screen made tall; never more than the room the screen's foot gives it (placeFoot).
 * `yielding`: the two lines at the caret (and the 4px under the last), the rest given to the list open above it.
 */
export function editorMaxHeight(tall: boolean, yielding = false): string {
  return `min(${yielding ? 'calc(2lh + 4px)' : tall ? '65dvh' : 'calc(10lh + 16px)'}, var(--coordinator-editor-room, 100dvh))`;
}

export function isEditorLong(el: HTMLElement): boolean {
  return el.scrollHeight > EDITOR_LONG_HEIGHT_PX;
}

export function labelAccessibleText(node: Inline): string {
  if (node.type === 'taskLabel') return formatTask(node.attrs.id, node.attrs.title);
  if (node.type === 'answerLabel') return `${node.attrs.task} ${node.attrs.answer}`;
  if (node.type === 'skillLabel') return `${node.attrs.invocation}${node.attrs.name}`;
  if (node.type === 'automationLabel') return node.attrs.id;
  return '';
}

export function createLabelSlot(doc: globalThis.Document, typeName: string, ariaLabel: string): HTMLImageElement {
  const slot = doc.createElement('img');
  slot.src = TRANSPARENT_SLOT_SRC;
  slot.alt = '';
  slot.draggable = false;
  slot.dataset.labelSlot = typeName;
  slot.setAttribute('role', 'img');
  slot.setAttribute('aria-label', ariaLabel);
  slot.className = LABEL_SLOT_CLASS;
  return slot;
}

export type DraftHintPlacement =
  | { kind: 'none' }
  | { kind: 'empty' }
  | { kind: 'afterLabel'; pos: number };

/** Single owner of deciding whether a document shows the empty-line placeholder, an inline hint after a label, or none. */
export function describeDraftHint(doc: Document): DraftHintPlacement {
  let pos = 1;
  let lastLabelPos: number | null = null;
  for (let pIndex = 0; pIndex < doc.content.length; pIndex++) {
    if (pIndex > 0) pos += 2;
    const paragraph = doc.content[pIndex]!;
    for (const node of paragraph.content ?? []) {
      if (hasInlineContent(node.type, node.type === 'text' ? node.text : undefined)) {
        return { kind: 'none' };
      }
      if (INLINE_HINT_LABEL_TYPES.has(node.type)) {
        lastLabelPos = pos;
      }
      pos += node.type === 'text' ? node.text.length : 1;
    }
  }
  return lastLabelPos === null ? { kind: 'empty' } : { kind: 'afterLabel', pos: lastLabelPos };
}

export type AtomLayerEntry = {
  slot: HTMLImageElement;
  face: HTMLElement;
};

/**
 * Single layout owner for aligning `[data-label-slot]` transparent images inside the editable DOM
 * with `[data-label-face]` elements and the inline draft hint inside `[data-label-layer]`.
 */
export function layoutAtomLayer({
  editableRoot,
  layer,
  entries,
  hint,
  hintSlot,
  hintText,
  reorderFaces = false,
}: {
  editableRoot: HTMLElement;
  layer: HTMLElement;
  entries: readonly AtomLayerEntry[];
  hint: HTMLElement | null;
  hintSlot: HTMLElement | null;
  hintText: string | null;
  reorderFaces?: boolean;
}): void {
  if (!layer.isConnected || !editableRoot.isConnected) return;
  // With no labels or inline hint there is nothing to align with the editor.
  if (!entries.length && !hintSlot) {
    if (hint) {
      hint.hidden = true;
      hint.removeAttribute('data-placeholder');
    }
    return;
  }
  const style = getComputedStyle(editableRoot);
  layer.style.font = style.font;
  layer.style.letterSpacing = style.letterSpacing;
  // A face stands outside the text: the room of one written line is the widest it can be, its name cut short in it.
  layer.style.setProperty('--label-room',
    `${editableRoot.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)}px`);
  if (reorderFaces) {
    // A label inserted in the middle is also in the middle of the accessible/action order outside the editor.
    entries.forEach(({ face }, i) => {
      if (layer.children[i] !== face) layer.insertBefore(face, layer.children[i] ?? null);
    });
  }
  // Measure a full text line and its baseline in each face. The image occupies exactly that same inline box.
  // This preserves the surrounding line's baseline and height, including after a wrap and a font-size change.
  // Read every face before sizing any slot, so each label does not force the next layout.
  const sizes: { slot: HTMLImageElement; box: DOMRect; at: DOMRect }[] = [];
  for (const { slot, face } of entries) {
    const baseline = face.querySelector<HTMLElement>('[data-label-baseline]');
    if (!baseline || !slot.isConnected) continue;
    const box = face.getBoundingClientRect();
    const at = baseline.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    sizes.push({ slot, box, at });
  }
  for (const { slot, box, at } of sizes) {
    slot.style.width = `${box.width}px`;
    slot.style.height = `${box.height}px`;
    slot.style.verticalAlign = `${at.top - box.bottom}px`;
  }
  const origin = layer.getBoundingClientRect();
  // Slot layout is now final; read all positions before placing the faces.
  const positions = entries.map(({ slot, face }) => ({ face, box: slot.getBoundingClientRect() }));
  for (const { face, box } of positions) {
    // Native caret projection ignores transforms. Relative offsets keep the face in the same normal flow as
    // the editable root, and supply the actual layout coordinates to that projection.
    face.style.left = `${box.left - origin.left}px`;
    face.style.top = `${box.top - origin.top}px`;
  }
  if (hint) {
    const box = hintSlot?.isConnected ? hintSlot.getBoundingClientRect() : undefined;
    const root = editableRoot.getBoundingClientRect();
    const room = box ? Math.max(0, Math.floor(root.right - Number.parseFloat(style.paddingRight) - box.right)) : 0;
    hint.hidden = !box || !hintText || room < 4 * Number.parseFloat(style.fontSize);
    if (box && hintText && !hint.hidden) {
      hint.dataset.placeholder = hintText;
      if (hint.textContent !== hintText) hint.textContent = hintText;
      hint.style.left = `${box.right - origin.left}px`;
      hint.style.top = `${box.top - origin.top}px`;
      hint.style.width = `${room}px`;
    } else {
      hint.removeAttribute('data-placeholder');
    }
  }
}
