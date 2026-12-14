import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { startI18n, i18n } from '@alpacawork/i18n';
import type { Editor } from '@tiptap/react';
import { createRef } from 'react';
import { useDraftStore } from '@/features/forms/draft-store';
import { currentInputDraftDocument, useOpenInputDraft } from '@/features/coordinator/editor/draft';
import { serialize, taskLabel } from '@/features/coordinator/editor/document';
import { readShellDocument } from '@/features/coordinator/editor/shell-document';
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

function mountShell() {
  return render(
    <TestWorkspace>
      <Harness />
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

  test('readShellDocument preserves inline task labels, text, and ProseMirror caret offset', () => {
    const label = taskLabel({ id: 'T42', title: 'Optimize input' });
    const root = document.createElement('div');
    const p = document.createElement('p');
    const atom = document.createElement('span');
    atom.setAttribute('data-shell-atom', '0');
    atom.textContent = 'T42 Optimize input';
    const text = document.createTextNode(' hello');
    p.append(atom, text);
    root.append(p);
    document.body.append(root);

    const range = document.createRange();
    range.setStart(text, 6);
    range.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const result = readShellDocument(root, [label], sel);
    root.remove();

    expect(result.doc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [label, { type: 'text', text: ' hello' }] }],
    });
    // Paragraph starts at 1, atom occupies 1 unit -> 2, plus 6 chars -> 8.
    expect(result.caret).toBe(8);
  });
});
