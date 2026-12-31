import { flushSync } from 'react-dom';
import type { Editor as TiptapEditor } from '@tiptap/core';
import type { SentIntent } from '../reader-send';
import { readerTurn } from '@/features/reader/submission';
import type { Task } from '@/data/types';
import { clearedEditableIntent, editableIntentValues } from './editable-intent';
import { i18n } from '@alpacawork/i18n';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { useLayoutEffect } from 'react';
import { draftKey, useDraftStore, writeDrafts, type DraftEntry } from '@/features/forms/draft-store';
import { currentProjects, useWorkspaceInfo } from '@/data/queries';
import { useConversation, type AnswerAt, type FocusAt } from '../coordinator';
import { NARROW_QUERY, useViewStore } from '@/state/view-store';
import { documentSchema, draftDocument, emptyDocument, hasReaderOperation, inlines, replyTo, taskLabel, sameAnswer, type AutomationBadge, type Document, type Inline } from './document';
import { deviceValue, jsonCodec } from '@/lib/device-storage';
import { notify } from '@/lib/notify';
import { afterSend, badged, closed, edited, givenBack, guideAsked, holdsTheirs, observed, offered, replaced, unbadged, withLine } from './lifecycle';
import { EMPTY_DOC_JSON, EMPTY_INPUT_VALUES, openCoordinatorDraft } from './coordinator-draft';
import { projectInput, editProjectedInput, type InputEdit } from './input-ownership';

let cachedRawDoc = EMPTY_DOC_JSON;
let cachedParsedDoc: Document = emptyDocument();
/** Read-only parse cache so multiple narrow selectors on one keystroke parse `values.doc` once. */
function readDraftDocument(values: Record<string, string>): Document {
  const raw = values.doc ?? EMPTY_DOC_JSON;
  if (raw === cachedRawDoc) return cachedParsedDoc;
  const parsed = draftDocument(values);
  cachedRawDoc = raw;
  cachedParsedDoc = parsed;
  return parsed;
}

/** The input a recording holds, and when it began: its words come later than they were spoken. */
const useVoiceLock = create<{ key: string | null; since: number }>(() => ({ key: null, since: 0 }));
const editingEntry = (key: string) => {
  const entry = useDraftStore.getState().entries[key];
  return entry?.status === 'editing' ? entry : null;
};
/** The entry to write to now: being edited, and not held by voice. Voice's own words write to `editingEntry` past its hold. */
const writableEntry = (key: string) => useVoiceLock.getState().key === key ? null : editingEntry(key);

/** The single write boundary for changes to what the input currently shows. */
export function mutateInput(key: string, transform: (visible: Record<string, string>) => Record<string, string> | null, edit?: InputEdit, voice = false): boolean {
  if (!voice && useVoiceLock.getState().key === key) return false;
  const entries = useDraftStore.getState().entries;
  const existing = entries[key];
  if (existing && existing.status !== 'editing') return false;
  const visible = existing ? projectInput(entries, key)! : EMPTY_INPUT_VALUES;
  const values = transform(visible);
  if (!values) return false;
  if (!existing) {
    // Open through the single draft opener if an action (e.g. answering a question) writes before the input mounts.
    return openCoordinatorDraft(key, values);
  }
  return writeDrafts(editProjectedInput(entries, key, values, edit));
}

/** The visible coordinator input values for `key` from `entries`, or an empty prepared snapshot before open commits. */
export function readInputDraftValues(entries: Record<string, DraftEntry>, key: string): Record<string, string> {
  return projectInput(entries, key) ?? EMPTY_INPUT_VALUES;
}
/** Imperative snapshot of the visible coordinator input values for `key` (event handlers, effects, editor sync). */
export function currentInputDraftValues(key: string): Record<string, string> {
  return readInputDraftValues(useDraftStore.getState().entries, key);
}
/** Imperative freshly-parsed document for `key` (editor initialization, submission). */
export function currentInputDraftDocument(key: string): Document {
  return draftDocument(currentInputDraftValues(key));
}

/**
 * Read-only canonical coordinator draft key for the active workspace and conversation.
 * Subscribes only to workspace root and conversation ID, never to draft text, and performs no store writes.
 */
export function useInputDraftKey(): string {
  const id = useConversation(state => state.conversation?.id) ?? 'loading';
  const root = useWorkspaceInfo(info => info.root);
  return draftKey(root, 'coordinator', id);
}

/**
 * Opens and retains the one canonical coordinator draft for the active workspace and conversation.
 * Called only by `CoordinatorInput`; read-only consumers use `useInputDraftKey`.
 */
export function useOpenInputDraft(): string {
  const id = useConversation(state => state.conversation?.id) ?? 'loading';
  const root = useWorkspaceInfo(info => info.root);
  const key = draftKey(root, 'coordinator', id);
  // Opened once committed: drawing never writes the draft store.
  useLayoutEffect(() => {
    openCoordinatorDraft(key);
  }, [key]);
  return key;
}

/**
 * The one reactive read path for surfaces around the coordinator input: selects only the fields or derived facts that
 * surface displays, compared shallowly so ordinary typing never redraws outer components.
 */
export function useInputDraftSelector<T>(
  key: string,
  select: (values: Record<string, string>, doc: () => Document) => T,
): T {
  return useDraftStore(useShallow(state => {
    const values = readInputDraftValues(state.entries, key);
    return select(values, () => readDraftDocument(values));
  }));
}

export const useInputDraftLocked = (key: string) => useVoiceLock(state => state.key === key);
export const useDraftUnavailable = () => useDraftStore(state => state.unavailable);

/** Every change the person makes (the editor, an answer pressed in a report) comes here, and makes it theirs. */
export function changeInputDraft(key: string, transform: (current: Document) => Document, voice = false, edit?: InputEdit) {
  return mutateInput(key, values => {
    const changed = edited(values, transform, voice ? useVoiceLock.getState().since : undefined);
    return changed && { ...changed.values, ...(!hasReaderOperation(changed.document) ? clearedEditableIntent() : {}) };
  }, edit, voice);
}
/** What the screen shows, the panel's Task over the project in view (each as its index has it): the lifecycle's one seed (lifecycle.ts). */
export function observeInputDraft(key: string, screen: Parameters<typeof observed>[1]) {
  mutateInput(key, values => observed(values, screen));
}
/** The screen left `task`: the panel closed on it, or it was the project in view (lifecycle.ts). */
export function closeInputDraft(key: string, task: string) {
  mutateInput(key, values => closed(values, task));
}
/** A review's send-back enters the one editable document with the versions actually reviewed. */
export function intendInDraft(key: string, task: Task, intent: SentIntent, words: string) {
  const line: Document['content'][number] = { type: 'paragraph', content: [taskLabel(task),
    { type: 'text', text: ` ${words}`, marks: [{ type: 'readerOperation' }] }] };
  return mutateInput(key, values => {
    const edit = edited(values, current => hasReaderOperation(current) ? current : withLine(values, line)(current));
    return edit && { ...edit.values, ...editableIntentValues(intent, readerTurn(task)) };
  });
}
export function lockInputVoice(key: string, active: boolean) {
  if (active || useVoiceLock.getState().key === key) useVoiceLock.setState({ key: active ? key : null, since: Date.now() });
}

let coordinatorField: { element: HTMLElement; commit: () => void; place?: (at: true | FocusAt) => void } | null = null;
export function registerCoordinatorField(
  element: HTMLElement,
  commit: () => void = () => {},
  place?: (at: true | FocusAt) => void,
) {
  const field = { element, commit, place };
  coordinatorField = field;
  return () => { if (coordinatorField === field) coordinatorField = null; };
}
type Editor = TiptapEditor;
/** Right after that chip or label in the editor's document, where its words are written; null when it is not there. */
export function afterAtom(editor: Editor, at: FocusAt) {
  let found = null as number | null;
  editor.state.doc.descendants((node, pos) => {
    if ('label' in at ? node.type.name === 'taskLabel' && node.attrs.id === at.label
      : 'automation' in at ? node.type.name === 'automationLabel' && node.attrs.id === at.automation
      : node.type.name === 'answerLabel' && sameAnswer(node.attrs as AnswerAt, at)) found = pos + node.nodeSize;
    return found === null;
  });
  // After a label, past the space put in with it, where # leaves the caret.
  if (found !== null && ('label' in at || 'automation' in at) && editor.state.doc.textBetween(found, Math.min(found + 1, editor.state.doc.content.size)) === ' ') found += 1;
  return found;
}
/** The committed editor and its connected surface deliver the same pending handoff. */
export function applyCoordinatorFocus() {
  const state = useConversation.getState(), registered = coordinatorField, at = state.focusRequested;
  const field = registered?.element;
  if (!at || !state.open || !registered || !field?.isConnected) return;
  // A connected surface can precede React's next draft render. Commit the canonical
  // document before resolving its end/answer position or consuming this handoff.
  registered.commit();
  // Consume before calling into the editor: a redraw must not replay a user request.
  useConversation.setState({ focusRequested: false });
  const editor = (field as HTMLElement & { editor?: Editor }).editor;
  if (editor) {
    editor.commands.focus(at === true ? 'end' : afterAtom(editor, at) ?? 'end');
    // Rebuild the native range from the committed editor selection. After restoring
    // atoms, Chromium can report the right range but still type at its old offset.
    field.ownerDocument.getSelection()?.removeAllRanges();
    editor.view.focus();
  } else {
    field.focus();
    registered.place?.(at);
  }
}
/** Brings the input up with focus: at the end of what is written, or right after an answer's chip or a task's label (`at`). */
export function focusCoordinator(at: true | FocusAt = true) {
  // Commit the connected editor in the activating press, keeping native mobile activation.
  // The commit effects consume this request once, after committing its document.
  flushSync(() => {
    useConversation.setState({ focusRequested: at });
    useConversation.getState().setOpen(true);
  });
}
/**
 * The one way an answer goes from a report into the input: written into the draft, then on a wide screen the input
 * opens on it with focus. On a phone the input stays as it is, up or down, and focus stays where it is: focus in the
 * input raises the keyboard under the press. The answer is in the input when the person brings it up. `write`: the
 * answer put in asks for words to follow (Other), so the input opens with focus right after its chip on a phone too,
 * the keyboard rising for what was pressed for.
 */
export function answerInDraft(key: string, transform: (current: Document) => Document, write: AnswerAt | null = null) {
  changeInputDraft(key, transform);
  if (write) focusCoordinator(write);
  else if (!matchMedia(NARROW_QUERY).matches) focusCoordinator();
  else useConversation.setState(state => ({ written: state.written + 1 }));
}
function focusReader() {
  document.querySelector<HTMLElement>("[data-reader-title]")?.focus({ preventScroll: true });
}
export function leaveCoordinator() {
  useConversation.getState().setOpen(false); focusReader();
}

/** A label as the input puts one in, by # or from the screen: the label, then a space to write on after it. */
export const labelContent = (type: string, attrs: Record<string, unknown>) => [{ type, attrs }, { type: 'text', text: ' ' }];

/**
 * The one way a task's label goes from the screen into the input (the reader head's insert mark), the label # puts in:
 * where the input's caret is, also while the input is folded (at its start until it has had one, or while the input
 * has never been opened), the input then coming up with focus right after the label. A label of the same task already in the input is not put in twice:
 * the caret goes right after it. Labels of other tasks stay; the message is about each. False when the input cannot be
 * written to now (sending, voice), and nothing changes. Whether the workspace takes writes at all is the press's to
 * know (it is not offered then, as #).
 */
export function taskInDraft(task: { id: string; title: string }): boolean {
  const { root, conversation } = useConversation.getState(), registered = coordinatorField;
  const key = draftKey(root, 'coordinator', conversation?.id ?? 'loading');
  if (!writableEntry(key)) return false;
  const label = labelContent('taskLabel', { id: task.id, title: task.title });
  // A folded input keeps its editor, and its caret, off the page: the caret still says where the label goes.
  const editor = (registered?.element as (HTMLElement & { editor?: Editor }) | undefined)?.editor;
  if (editor && !editor.isDestroyed) {
    if (!editor.isEditable) return false;
    registered!.commit();
    // At the caret's end: words the person selected are theirs, not this press's to replace.
    if (afterAtom(editor, { label: task.id }) === null) editor.chain().insertContentAt(editor.state.selection.to, label).run();
  } else mutateInput(key, values => edited(values, current => inlines(current).some(node => node.type === 'taskLabel' && node.attrs.id === task.id) ? current : atStart(current, label as Inline[]))?.values ?? null);
  focusCoordinator({ label: task.id });
  return true;
}
const atStart = (doc: Document, put: Inline[]): Document => {
  const [first, ...rest] = doc.content;
  return { ...doc, content: [{ ...first ?? { type: 'paragraph' }, content: [...put, ...first?.content ?? []] }, ...rest] };
};

/** Only the reply icon writes this reference; all other editing uses ordinary document operations. */
export function replyInDraft(reply: { id: string; answeredAt: string }) {
  const { root, conversation } = useConversation.getState();
  if (!conversation) return;
  const key = draftKey(root, 'coordinator', conversation.id), entry = writableEntry(key);
  if (!entry) return;
  if (mutateInput(key, values => edited(values, current => replyTo(current, reply))?.values ?? null)) focusCoordinator();
}

/**
 * The one way the screen says which automation the input is about: an automation opened (`{ id, name }`), or one of its
 * results (`run`). Its badge
 * goes in at the input's start (see `badged`). An opening fills only an input with nothing of the person's in it and
 * leaves focus where it is; a press for that automation (`pressed`: asking about the one open) puts its badge in place
 * of another even beside their words, and brings the input up with focus. False when the input cannot be written to now
 * (sending, voice).
 */
export function automationInDraft(target: { id: string; name: string; run?: AutomationBadge['run'] }, { pressed = false }: { pressed?: boolean } = {}): boolean {
  const { root, conversation } = useConversation.getState();
  const key = draftKey(root, 'coordinator', conversation?.id ?? 'loading');
  if (!writableEntry(key)) return false;
  mutateInput(key, values => badged(values, { ...target, id: target.id as AutomationBadge['id'] }, pressed));
  if (pressed) focusCoordinator({ automation: target.id });
  return true;
}
/**
 * The screen shows no automation but `kept` (its ID, or null for none): a draft holding only another's badge empties,
 * whenever and by whatever page that badge was put in.
 */
export function automationLeftDraft(kept: string | null) {
  const { root, conversation } = useConversation.getState();
  mutateInput(draftKey(root, 'coordinator', conversation?.id ?? 'loading'), values => unbadged(values, kept));
}

const wordsLine = (words: string): Document['content'][number] => ({ type: 'paragraph', content: words.split('\n').flatMap((text, at) =>
  [...at ? [{ type: 'hardBreak' as const }] : [], ...text ? [{ type: 'text' as const, text }] : []]) });
/**
 * An example (the empty conversation's, or a guide's addition) put in the input, for the person to send or change; its
 * lines kept as lines. It goes after what the person wrote and the examples they picked before, which are never discarded
 * (`offered` in lifecycle.ts).
 */
export function exampleInDraft(words: string) {
  const { root, conversation } = useConversation.getState();
  const key = draftKey(root, 'coordinator', conversation?.id ?? 'loading'), entry = writableEntry(key);
  if (!entry) return;
  const line = wordsLine(words);
  let unchanged = false;
  const changed = mutateInput(key, visible => {
    const values = offered(visible, line);
    unchanged = !values;
    return values;
  });
  if (unchanged || changed) focusCoordinator();
}

/**
 * The person's writing that a whole request took the place of, kept on this device (a reload included) until it can go
 * back into the input (returnSetAside).
 */
export const inputSetAside = deviceValue<Record<string, string> | null>('alpacawork.setAsideInput', jsonCodec<Record<string, string> | null>(value => {
  const values = value as Record<string, string> | null;
  return values && typeof values === 'object' && Object.values(values).every(each => typeof each === 'string')
    && documentSchema.safeParse(JSON.parse(values.doc ?? 'null')).success ? values : null;
}), null);

/** Whether a whole request can be put in now: not while a file of theirs is on its way, which would land in it; said why. */
export function requestFits(): boolean {
  const { root, conversation } = useConversation.getState();
  if (!currentInputDraftValues(draftKey(root, 'coordinator', conversation?.id ?? 'loading')).uploadOps) return true;
  notify.info(i18n.t('ui:coordinatorCard.filesSending'));
  return false;
}
const projectInView = () => currentProjects().find(({ id }) => id === useViewStore.getState().project) ?? null;
/**
 * A whole request (`guide`'s, or one a screen offers to ask) put in the input by itself: an example or an earlier
 * request there is replaced, and the person's own writing is set aside first. False when it was not put in.
 */
export function requestInDraft(words: string, guide = ''): boolean {
  const { root, conversation } = useConversation.getState();
  const key = draftKey(root, 'coordinator', conversation?.id ?? 'loading');
  if (!writableEntry(key) || !requestFits()) return false;
  const { values, aside } = replaced(currentInputDraftValues(key), wordsLine(words), guide, inputSetAside.get(), projectInView());
  if (aside) inputSetAside.set(aside);
  mutateInput(key, () => values);
  focusCoordinator();
  return true;
}

/** A request a screen offers to ask, put in as `requestInDraft` does; what becomes of the person's own writing is said. */
export function askInDraft(request: string) {
  if (requestInDraft(request) && inputSetAside.get()) notify.info(i18n.t('tree:guide.draftAside'));
}

/** A guide's request in the input as it was put in, nothing of the person's written on it, is taken out. */
export function dropRequest() {
  const { root, conversation } = useConversation.getState(), key = draftKey(root, 'coordinator', conversation?.id ?? 'loading');
  const values = currentInputDraftValues(key);
  if (writableEntry(key) && guideAsked(values, draftDocument(values)) && !holdsTheirs(values)) mutateInput(key, now => afterSend(now, emptyDocument()));
}

/** What was set aside goes back into an input that holds nothing; `key`: the input in sight. */
export function returnSetAside(key: string) {
  const aside = inputSetAside.get();
  if (!aside || !writableEntry(key) || !givenBack(currentInputDraftValues(key), aside)) return;
  mutateInput(key, values => givenBack(values, aside));
  inputSetAside.remove();
}

/**
 * Inserts a task-addressed multi-line request template into the coordinator draft
 * (replacing a prepared seed or appending after the user's own words) and focuses the input.
 */
export function taskTextInDraft(task: { id: string; title: string }, words: string): boolean {
  const { root, conversation } = useConversation.getState();
  const key = draftKey(root, 'coordinator', conversation?.id ?? 'loading');
  if (!writableEntry(key)) return false;
  const textInlines: Inline[] = words.split('\n').flatMap((text, at) =>
    [...at ? [{ type: 'hardBreak' as const }] : [], ...text ? [{ type: 'text' as const, text }] : []]);
  const line: Document['content'][number] = {
    type: 'paragraph',
    content: [taskLabel(task), { type: 'text', text: ' ' }, ...textInlines],
  };
  const changed = mutateInput(key, visible => edited(visible, withLine(visible, line))?.values ?? null);
  if (changed) focusCoordinator();
  return changed;
}
