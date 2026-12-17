import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { hasInlineContent } from './document';
import { EMPTY_PLACEHOLDER_CLASS, INLINE_HINT_LABEL_TYPES } from './editor-surface';

/** A draft's hint has no document position or layout width, so native caret hit testing stays the browser's. */
export function draftPlaceholder(text: () => string) {
  return Extension.create({ name: 'draftPlaceholder', addProseMirrorPlugins: () => [new Plugin({
    props: { decorations: state => {
      let content = false, lastLabel: number | null = null;
      state.doc.descendants((node, pos) => {
        if (content) return false;
        content = hasInlineContent(node.type.name, node.text);
        if (INLINE_HINT_LABEL_TYPES.has(node.type.name)) lastLabel = pos;
        return !content;
      });
      if (content) return null;
      return DecorationSet.create(state.doc, [lastLabel === null
        ? Decoration.node(0, state.doc.firstChild!.nodeSize, { 'data-placeholder': text(),
          class: EMPTY_PLACEHOLDER_CLASS })
        : Decoration.node(lastLabel, lastLabel + 1, {
          // The slot is childless. Its visual hint is drawn by the same surface as the label's face.
          'data-draft-hint': text() })]);
    } },
  })] });
}
