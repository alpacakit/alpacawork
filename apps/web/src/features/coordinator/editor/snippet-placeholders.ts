import { Extension } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { snippetPlaceholders } from '@alpacawork/contract';
import { isComposingKey } from '@/components/ui/composing';

type Range = { from: number; to: number };
/** The placeholders written in the input, read from its words: they last as long as the draft does. */
export function placeholdersIn(doc: Node): Range[] {
  const found: Range[] = [];
  doc.descendants((node, pos) => {
    if (node.isText) for (const { index, length } of snippetPlaceholders(node.text!)) found.push({ from: pos + index, to: pos + index + length });
  });
  return found;
}
const select = (tr: Transaction, { from, to }: Range) => tr.setSelection(TextSelection.create(tr.doc, from, to)).scrollIntoView();
/** The snippet being filled in: past its last placeholder, Tab goes to its end. Over once the caret is elsewhere, or its words are gone. */
const filledKey = new PluginKey<Range | null>('snippet-filled');
/** A snippet put in at `range` begins at its first placeholder; without one, the caret stays after it. */
export function beginPlaceholders(tr: Transaction, range: Range) {
  const first = placeholdersIn(tr.doc).find(({ from, to }) => from >= range.from && to <= range.to);
  return (first ? select(tr, first) : tr).setMeta(filledKey, first ? range : null);
}
/** Tab's next stop, or Shift+Tab's earlier one. None left, it is the page's: the input never holds the focus in. */
function move(state: EditorState, back: boolean): Transaction | null {
  const { from, to } = state.selection, all = placeholdersIn(state.doc);
  // A selected placeholder is left by its far side; one the caret is in or before is still to come.
  const stop = back ? all.filter(each => each.to <= from).at(-1) : all.find(each => state.selection.empty ? each.to > to : each.from >= to);
  if (stop) return select(state.tr, stop);
  const filled = filledKey.getState(state);
  return !back && filled && to < filled.to ? select(state.tr, { from: filled.to, to: filled.to }).setMeta(filledKey, null) : null;
}
/** Placeholders are marked and gone between with Tab; pressing one takes all of it, since a phone has no Tab. `held`: a list is open, and the keys are its. */
export const snippetPlaceholderKeys = (held: () => boolean) => Extension.create({ name: 'snippetPlaceholders', addProseMirrorPlugins: () => [new Plugin<Range | null>({ key: filledKey,
    state: { init: () => null, apply: (tr, before) => {
      const set = tr.getMeta(filledKey) as Range | null | undefined;
      if (set !== undefined) return set;
      // What is written on after its end is not its own.
      const filled = before && { from: tr.mapping.map(before.from, -1), to: tr.mapping.map(before.to, -1) };
      return filled && filled.from < filled.to && tr.selection.from >= filled.from && tr.selection.to <= filled.to ? filled : null;
    } },
    props: {
      decorations: state => DecorationSet.create(state.doc, placeholdersIn(state.doc).map(({ from, to }) =>
        Decoration.inline(from, to, { 'data-snippet-placeholder': '', class: 'rounded-control bg-hover' }))),
      handleKeyDown: (view, event) => {
        if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey || view.composing || isComposingKey(event) || !view.editable || held()) return false;
        const tr = move(view.state, event.shiftKey);
        if (!tr) return false;
        event.preventDefault();
        view.dispatch(tr);
        return true;
      },
      handleClick: (view, pos, event) => {
        const pressed = placeholdersIn(view.state.doc).find(each => each.from < pos && pos < each.to);
        if (!pressed || event.shiftKey || !view.editable) return false;
        view.dispatch(select(view.state.tr, pressed));
        return true;
      },
    },
  })] });
