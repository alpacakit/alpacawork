import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { startI18n, i18n } from '@alpacawork/i18n';
import type { Editor } from '@tiptap/react';
import { createRef } from 'react';
import { useDraftStore } from '@/features/forms/draft-store';
import { changeInputDraft, currentInputDraftDocument, useOpenInputDraft } from '@/features/coordinator/editor/draft';
import { serialize, taskLabel, type Inline } from '@/features/coordinator/editor/document';
import { readShellDocument, removeInlineAtPos } from '@/features/coordinator/editor/shell-document';
import { DeferredLabelEditor } from '@/features/coordinator/editor/DeferredLabelEditor';
import type { SkillCatalog } from '@/features/coordinator/editor/skills';
import { TestWorkspace } from './fixtures';
import { SERVED, setConversationState } from './conversation-fixture';

beforeAll(async () => { await startI18n(); await i18n.changeLanguage('en'); });

const catalog: SkillCatalog = { status: 'ready', profile: 'claude', skills: [] };

function Harness({ disabled = false }: { disabled?: boolean }) {
  const draftKey = useOpenInputDraft();
  const editorRef = createRef<Editor | null>();
  return <DeferredLabelEditor
    draftKey={draftKey}
    catalog={catalog}
    onSend={() => {}}
    disabled={disabled}
    attaching
    tall={false}
    placeholder="Ask anything"
    onLong={() => {}}
    editorRef={editorRef}
  />;
}

function mountShell(disabled = false) {
  return render(
    <TestWorkspace>
      <Harness disabled={disabled} />
    </TestWorkspace>,
  );
}

afterEach(() => {
  cleanup();
  useDraftStore.setState({ entries: {}, unavailable: false });
  setConversationState({ conversation: null, open: false, expanded: false, focusRequested: false, listen: false });
  vi.restoreAllMocks();
});

describe('DeferredLabelEditor', () => {
  test('renders lightweight shell with [data-label-layer] and survives browser DOM replacement + external draft update without crashing', () => {
    useDraftStore.setState({ entries: {}, unavailable: false });
    setConversationState({
      conversation: { id: 'conv-dom-owner', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] },
      open: true,
      expanded: false,
      focusRequested: false,
      listen: false,
    });

    mountShell();
    const key = Object.keys(useDraftStore.getState().entries).find(each => each.includes('"coordinator"'))!;
    act(() => {
      changeInputDraft(key, () => ({
        type: 'doc',
        content: [{ type: 'paragraph', content: [taskLabel({ id: 'T12', title: 'Initial' })] }],
      }));
    });

    const shell = document.querySelector<HTMLElement>('[data-one-input][data-editor-shell]')!;
    const layer = document.querySelector<HTMLElement>('[data-label-layer]')!;
    expect(layer.querySelectorAll('[data-label="task"]').length).toBe(1);

    // Simulate browser Ctrl+A -> Delete -> typing "hello" directly inside contentEditable (removing React-unowned <p>/<img>).
    shell.replaceChildren(document.createTextNode('hello'));
    fireEvent.input(shell);
    expect(serialize(currentInputDraftDocument(key))).toBe('hello');
    expect(layer.querySelectorAll('[data-label="task"]').length).toBe(0);

    // External draft update adds T12 back while the shell is still active: must never throw NotFoundError (removeChild).
    expect(() => {
      act(() => {
        changeInputDraft(key, current => ({
          type: 'doc',
          content: [{ type: 'paragraph', content: [taskLabel({ id: 'T12', title: 'Added' }), ...(current.content[0]?.content ?? [])] }],
        }));
      });
    }).not.toThrow();

    expect(layer.querySelectorAll('[data-label="task"]').length).toBe(1);
    expect(shell.textContent).toContain('hello');
    expect(serialize(currentInputDraftDocument(key))).toBe('T12（Added） hello');
  });

  test('preserves previous canonical draft when shell DOM fails documentSchema validation (duplicate reply labels)', () => {
    useDraftStore.setState({ entries: {}, unavailable: false });
    setConversationState({
      conversation: { id: 'conv-a1', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] },
      open: true,
      expanded: false,
      focusRequested: false,
      listen: false,
    });

    mountShell();
    const key = Object.keys(useDraftStore.getState().entries).find(each => each.includes('"coordinator"'))!;
    const reply: Inline = { type: 'replyLabel', attrs: { id: 'req-1', answeredAt: '2026-12-14T00:00:00Z' } };
    act(() => {
      changeInputDraft(key, () => ({
        type: 'doc',
        content: [{ type: 'paragraph', content: [reply, { type: 'text', text: 'keep me' }] }],
      }));
    });

    const shell = document.querySelector<HTMLElement>('[data-one-input][data-editor-shell]')!;
    const slot = shell.querySelector<HTMLImageElement>('[data-shell-atom-id]')!;
    // Duplicate the reply slot in the editable DOM to violate documentSchema's single-reply invariant.
    slot.parentElement!.append(slot.cloneNode(true));
    fireEvent.input(shell);

    // Canonical draft must remain intact rather than being silently replaced with an empty document.
    expect(serialize(currentInputDraftDocument(key))).toBe('keep me');
    expect(currentInputDraftDocument(key).content[0]?.content?.some(n => n.type === 'replyLabel')).toBe(true);
  });

  test('does not schedule idle preload when disabled', async () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');
    setConversationState({
      conversation: { id: 'conv-disabled', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] },
      open: true,
      expanded: false,
      focusRequested: false,
      listen: false,
    });

    mountShell(true);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(rafSpy).not.toHaveBeenCalled();
    expect(document.querySelector('[data-editor-shell]')).toBeTruthy();
  });

  test('renders lightweight shell on initial mount and preserves first characters and IME composition through handoff', async () => {
    useDraftStore.setState({ entries: {}, unavailable: false });
    setConversationState({
      conversation: { id: 'conv-deferred', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] },
      open: true,
      expanded: false,
      focusRequested: false,
      listen: false,
    });

    mountShell();

    // Initially renders the lightweight shell without instantiating Tiptap.
    const shell = document.querySelector<HTMLElement>('[data-one-input]')!;
    expect(shell).toBeTruthy();
    expect(shell.hasAttribute('data-editor-shell')).toBe(true);
    expect((shell as HTMLElement & { editor?: Editor }).editor).toBeUndefined();

    // Focus and start Japanese IME composition before the lazy editor finishes swapping in.
    fireEvent.focus(shell);
    fireEvent.compositionStart(shell);
    const p = shell.querySelector('p')!;
    p.textContent = 'にほん';
    fireEvent.input(shell);

    // Must not unmount or replace the shell while IME composition is active.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(document.querySelector('[data-editor-shell]')).toBe(shell);

    // Commit IME text and verify seamless handoff to Tiptap + canonical draft store.
    p.textContent = '日本語';
    const range = document.createRange();
    range.setStart(p.firstChild!, 3);
    range.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    fireEvent.compositionEnd(shell);

    await waitFor(() => {
      const field = document.querySelector<HTMLElement & { editor?: Editor }>('[data-one-input]');
      expect(field?.editor).toBeTruthy();
    });

    const editor = document.querySelector<HTMLElement & { editor?: Editor }>('[data-one-input]')!.editor!;
    expect(editor.getText()).toBe('日本語');
    const key = Object.keys(useDraftStore.getState().entries).find(each => each.includes('"coordinator"'))!;
    expect(serialize(currentInputDraftDocument(key))).toBe('日本語');
  });

  test('readShellDocument handles inline slots, Shift+Enter trailing break, Backspace on label, and duplicate-reply safeParse', () => {
    const label = taskLabel({ id: 'T42', title: 'Optimize input' });
    const root = document.createElement('div');
    const p = document.createElement('p');
    const slot = document.createElement('img');
    slot.setAttribute('data-shell-atom-id', '7');
    const text = document.createTextNode(' hello');
    p.append(slot, text);
    root.append(p);
    document.body.append(root);

    const range = document.createRange();
    range.setStart(text, 6);
    range.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const result = readShellDocument(root, new Map([[7, label]]), sel);
    expect(result.doc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [label, { type: 'text', text: ' hello' }] }],
    });
    // Paragraph starts at 1, atom occupies 1 unit -> 2, plus 6 chars -> 8.
    expect(result.caret).toBe(8);
    expect(result.survivingAtoms).toEqual([{ id: 7, pos: 1, node: label }]);

    // A2: Shift+Enter at end in white-space: break-spaces (browser inserts "\n\n" or "<br><br>") yields one hardBreak.
    root.innerHTML = '<p>hello\n\n</p>';
    expect(readShellDocument(root, new Map(), null).doc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }, { type: 'hardBreak' }] }],
    });
    root.innerHTML = '<p>hello<br><br></p>';
    expect(readShellDocument(root, new Map(), null).doc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }, { type: 'hardBreak' }] }],
    });
    root.innerHTML = '<p>hello<br><br data-shell-trailing=""></p>';
    expect(readShellDocument(root, new Map(), null).doc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }, { type: 'hardBreak' }] }],
    });

    // A2: Backspace deleting a label leaving a lone browser "\n" or "<br>" yields an empty paragraph (no "\n").
    root.innerHTML = '<p>\n</p>';
    expect(readShellDocument(root, new Map(), null).doc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph' }],
    });
    root.innerHTML = '<p><br></p>';
    expect(readShellDocument(root, new Map(), null).doc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph' }],
    });

    // A3: removeInlineAtPos removes only the inline atom at its exact canonical ProseMirror document position.
    const second = taskLabel({ id: 'T99', title: 'Second' });
    const doc = {
      type: 'doc' as const,
      content: [{ type: 'paragraph' as const, content: [label, { type: 'text' as const, text: ' mid ' }, second] }],
    };
    // label is at pos 1, " mid " is 5 chars (pos 2..7), second is at pos 7.
    expect(removeInlineAtPos(doc, 7)).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [label, { type: 'text', text: ' mid ' }] }],
    });

    root.remove();
  });
});
