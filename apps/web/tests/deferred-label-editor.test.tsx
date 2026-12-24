import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { startI18n, i18n } from '@alpacawork/i18n';
import type { Editor } from '@tiptap/react';
import { createRef } from 'react';
import { StepMap } from '@tiptap/pm/transform';
import { useDraftStore } from '@/features/forms/draft-store';
import { changeInputDraft, currentInputDraftDocument, useOpenInputDraft } from '@/features/coordinator/editor/draft';
import { serialize, taskLabel, type Inline } from '@/features/coordinator/editor/document';
import { mapUnitPosition } from '@/features/coordinator/editor/input-ownership';
import { bindSlotAtom, readShellDocument, removeInlineAtPos } from '@/features/coordinator/editor/shell-document';
import { DeferredLabelEditor, usePreloadLabelEditor } from '@/features/coordinator/editor/DeferredLabelEditor';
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

  test('restores a deleted label face and canonical node when browser Undo returns the slot element to the DOM', () => {
    useDraftStore.setState({ entries: {}, unavailable: false });
    setConversationState({
      conversation: { id: 'conv-undo', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] },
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
        content: [{ type: 'paragraph', content: [taskLabel({ id: 'T12', title: 'Undo me' }), { type: 'text', text: 'note' }] }],
      }));
    });

    const shell = document.querySelector<HTMLElement>('[data-one-input][data-editor-shell]')!;
    const layer = document.querySelector<HTMLElement>('[data-label-layer]')!;
    const p = shell.querySelector('p')!;
    const slot = shell.querySelector<HTMLImageElement>('img[data-label-slot]')!;
    expect(layer.querySelectorAll('[data-label="task"]').length).toBe(1);

    // Delete the label from the editable DOM and sync (mirrors Backspace before the lazy chunk loads).
    slot.remove();
    fireEvent.input(shell);
    expect(layer.querySelectorAll('[data-label="task"]').length).toBe(0);
    expect(serialize(currentInputDraftDocument(key))).toBe('note');

    // Browser native Undo puts the exact same slot element back into the DOM and fires `input`.
    p.prepend(slot);
    fireEvent.input(shell);
    expect(layer.querySelectorAll('[data-label="task"]').length).toBe(1);
    expect(layer.textContent).toContain('T12');
    expect(serialize(currentInputDraftDocument(key))).toBe('T12（Undo me） note');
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
    const slot = shell.querySelector<HTMLImageElement>('img[data-label-slot]')!;
    // Bind a second reply slot in the editable DOM to violate documentSchema's single-reply invariant.
    const extraSlot = slot.cloneNode(true) as HTMLImageElement;
    bindSlotAtom(extraSlot, 999, reply);
    slot.parentElement!.append(extraSlot);
    fireEvent.input(shell);

    // Canonical draft must remain intact rather than being silently replaced with an empty document.
    expect(serialize(currentInputDraftDocument(key))).toBe('keep me');
    expect(currentInputDraftDocument(key).content[0]?.content?.some(n => n.type === 'replyLabel')).toBe(true);
  });

  test('does not schedule idle preload when disabled', async () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');
    function PreloadProbe({ enabled }: { enabled: boolean }) {
      usePreloadLabelEditor(enabled);
      return null;
    }
    setConversationState({
      conversation: { id: 'conv-disabled', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] },
      open: true,
      expanded: false,
      focusRequested: false,
      listen: false,
    });

    render(<TestWorkspace><PreloadProbe enabled={false} /><Harness disabled={true} /></TestWorkspace>);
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
    slot.setAttribute('data-label-slot', 'taskLabel');
    bindSlotAtom(slot, 7, label);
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

    const result = readShellDocument(root, sel);
    expect(result.doc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [label, { type: 'text', text: ' hello' }] }],
    });
    // Paragraph starts at 1, atom occupies 1 unit -> 2, plus 6 chars -> 8.
    expect(result.caret).toBe(8);
    expect(result.survivingAtoms).toEqual([{ id: 7, pos: 1, node: label }]);
    expect(result.slots.get(7)).toBe(slot);

    // A2: Shift+Enter at end in white-space: break-spaces (browser inserts "\n\n" or "<br><br>") yields one hardBreak.
    root.innerHTML = '<p>hello\n\n</p>';
    expect(readShellDocument(root, null).doc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }, { type: 'hardBreak' }] }],
    });
    root.innerHTML = '<p>hello<br><br></p>';
    expect(readShellDocument(root, null).doc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }, { type: 'hardBreak' }] }],
    });
    root.innerHTML = '<p>hello<br><br data-shell-trailing=""></p>';
    expect(readShellDocument(root, null).doc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello' }, { type: 'hardBreak' }] }],
    });

    // A2: Backspace deleting a label leaving a lone browser "\n" or "<br>" yields an empty paragraph (no "\n").
    root.innerHTML = '<p>\n</p>';
    expect(readShellDocument(root, null).doc).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph' }],
    });
    root.innerHTML = '<p><br></p>';
    expect(readShellDocument(root, null).doc).toEqual({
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

  test('mapUnitPosition matches ProseMirror StepMap.map(pos, -1) across insertion, deletion, replacement, and multi-hunk ranges', () => {
    const cases: number[][] = [
      [],
      [0, 0, 3],
      [2, 0, 4],
      [1, 3, 0],
      [2, 3, 5],
      [0, 2, 1, 4, 0, 2, 6, 3, 0],
    ];
    for (const ranges of cases) {
      const stepMap = new StepMap(ranges);
      for (let pos = 0; pos <= 12; pos++) {
        expect(mapUnitPosition(ranges, pos)).toBe(stepMap.map(pos, -1));
      }
    }
  });

  test('shows Retry after a failed preload, recovers when Retry succeeds, and escalates to Reload page on repeated failure', async () => {
    // Part 1: failed preload -> open shows Retry (not Reload page) -> Retry succeeds and mounts the real editor.
    vi.resetModules();
    let recoverImportCount = 0;
    const StubLabelEditor = () => <div data-stub-label-editor>Rich editor ready</div>;
    vi.doMock('../src/features/coordinator/editor/LabelEditor', () => {
      recoverImportCount += 1;
      if (recoverImportCount <= 2) throw new TypeError('Failed to fetch dynamically imported module');
      return { LabelEditor: StubLabelEditor, typeTrigger: vi.fn() };
    });
    try {
      const [{ DeferredLabelEditor: FreshDeferredLabelEditor, preloadLabelEditor: freshPreloadLabelEditor }, { useConversation: freshUseConversation }, { useDraftStore: freshUseDraftStore, draftKey: freshDraftKey }, { TestWorkspace: FreshTestWorkspace }] = await Promise.all([
        import('../src/features/coordinator/editor/DeferredLabelEditor'),
        import('../src/features/coordinator/coordinator'),
        import('../src/features/forms/draft-store'),
        import('./fixtures'),
      ]);
      const freshKey = freshDraftKey('/fixture', 'coordinator', 'conv-1');
      freshUseConversation.setState({ root: '/fixture', open: true, expanded: true, focusRequested: false });
      freshUseDraftStore.setState({ entries: {}, unavailable: false });

      // Speculative preload fails before the user touches the input.
      await expect(freshPreloadLabelEditor()).resolves.toBeUndefined();
      expect(recoverImportCount).toBe(1);

      render(
        <FreshTestWorkspace>
          <FreshDeferredLabelEditor
            draftKey={freshKey}
            catalog={catalog}
            onSend={vi.fn()}
            disabled={false}
            attaching={false}
            tall={false}
            placeholder="Message the coordinator"
            onLong={vi.fn()}
            editorRef={{ current: null }}
          />
        </FreshTestWorkspace>,
      );

      const shell = document.querySelector<HTMLElement>('[data-one-input][data-editor-shell]')!;
      expect(shell).toBeTruthy();

      // Focusing after a failed preload still offers Retry (not Reload page).
      fireEvent.focus(shell);
      const alert = await waitFor(() => {
        const el = document.querySelector<HTMLElement>('[role="alert"][data-lazy-recovery]');
        expect(el).toBeTruthy();
        return el!;
      });
      expect(alert.getAttribute('data-lazy-recovery')).toBe('retry');
      expect(recoverImportCount).toBe(2);

      // Clicking/focusing the shell does not silently burn the single retry budget.
      fireEvent.click(shell);
      fireEvent.focus(shell);
      expect(recoverImportCount).toBe(2);
      expect(document.querySelector('[data-one-input][data-editor-shell]')).toBe(shell);

      // Clicking Retry recovers and mounts the real editor.
      fireEvent.click(alert.querySelector<HTMLButtonElement>('button')!);
      await waitFor(() => {
        expect(document.querySelector('[data-stub-label-editor]')).toBeTruthy();
      });
      expect(document.querySelector('[role="alert"]')).toBeNull();
      expect(recoverImportCount).toBe(3);
    } finally {
      cleanup();
      vi.doUnmock('../src/features/coordinator/editor/LabelEditor');
      vi.resetModules();
    }

    // Part 2: failed preload -> open shows Retry -> Retry also fails -> escalates to Reload page.
    let permanentImportCount = 0;
    vi.doMock('../src/features/coordinator/editor/LabelEditor', () => {
      permanentImportCount += 1;
      throw new TypeError('Failed to fetch dynamically imported module');
    });
    try {
      const [{ DeferredLabelEditor: FreshDeferredLabelEditor, preloadLabelEditor: freshPreloadLabelEditor }, { useConversation: freshUseConversation }, { useDraftStore: freshUseDraftStore, draftKey: freshDraftKey }, { TestWorkspace: FreshTestWorkspace }] = await Promise.all([
        import('../src/features/coordinator/editor/DeferredLabelEditor'),
        import('../src/features/coordinator/coordinator'),
        import('../src/features/forms/draft-store'),
        import('./fixtures'),
      ]);
      const freshKey = freshDraftKey('/fixture', 'coordinator', 'conv-2');
      freshUseConversation.setState({ root: '/fixture', open: true, expanded: true, focusRequested: false });
      freshUseDraftStore.setState({ entries: {}, unavailable: false });

      await expect(freshPreloadLabelEditor()).resolves.toBeUndefined();
      expect(permanentImportCount).toBe(1);

      render(
        <FreshTestWorkspace>
          <FreshDeferredLabelEditor
            draftKey={freshKey}
            catalog={catalog}
            onSend={vi.fn()}
            disabled={false}
            attaching={false}
            tall={false}
            placeholder="Message the coordinator"
            onLong={vi.fn()}
            editorRef={{ current: null }}
          />
        </FreshTestWorkspace>,
      );

      const shell = document.querySelector<HTMLElement>('[data-one-input][data-editor-shell]')!;
      fireEvent.focus(shell);
      const alert = await waitFor(() => {
        const el = document.querySelector<HTMLElement>('[role="alert"][data-lazy-recovery]');
        expect(el).toBeTruthy();
        return el!;
      });
      expect(alert.getAttribute('data-lazy-recovery')).toBe('retry');
      expect(permanentImportCount).toBe(2);

      // Clicking Retry fails again and escalates to Reload page.
      fireEvent.click(alert.querySelector<HTMLButtonElement>('button')!);
      await waitFor(() => {
        expect(document.querySelector('[role="alert"]')?.getAttribute('data-lazy-recovery')).toBe('reload');
      });
      expect(permanentImportCount).toBe(3);
    } finally {
      vi.doUnmock('../src/features/coordinator/editor/LabelEditor');
      vi.resetModules();
    }
  });

  test('renders answer badge without a Draft prefix inside the composer', () => {
    setConversationState({
      conversation: { id: 'conv-answer-badge', nextLaunch: { agent: 'claude', values: {} }, ...SERVED, busy: false, admitted: {}, cancelled: [], turns: [] },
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
        content: [{
          type: 'paragraph',
          content: [{
            type: 'answerLabel',
            attrs: { task: 'T1', question: 'q1', n: '1', name: 'Rename title', answer: '1-Rename' },
          }],
        }],
      }));
    });

    const badge = document.querySelector<HTMLElement>('[data-label="answer"]')!;
    expect(badge).toBeTruthy();
    expect(badge.textContent).toContain('1');
    expect(badge.textContent).toContain('Rename');
    expect(badge.textContent).not.toContain('Draft');
  });
});
