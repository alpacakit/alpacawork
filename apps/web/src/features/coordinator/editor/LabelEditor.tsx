import { READER_OPERATION_MARK, afterReaderOperationEdit } from './document';
import { createContext, useContext, useEffect, useCallback, useLayoutEffect, useRef, useState, type ReactNode, type CSSProperties } from 'react';
import { slideChips, stopChipMotion } from './answer-chips';
import { AnswerLabelView, AutomationLabelView, ReplyLabelView, SkillLabelView, TaskLabelView } from './label-views';
import { createPortal } from 'react-dom';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { Extension, Mark, Node, extensions, type JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Suggestion, { exitSuggestion, findSuggestionMatch } from '@tiptap/suggestion';
import { Plugin, PluginKey, TextSelection, NodeSelection } from '@tiptap/pm/state';
import { Fragment, Slice } from '@tiptap/pm/model';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { useTranslation } from 'react-i18next';
import { userTurn } from '@alpacawork/contract';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Message } from '@/components/ui/message';
import { TaskIcon } from '@/components/ui/state-label';
import { isComposingKey, observeComposition } from '@/components/ui/composing';
import { taskIndex, useProjects } from '@/data/queries';
import { useWorkspaceStore } from '@/data/workspace-store';
import { currentReader, useCurrentReader } from '@/state/view-store';
import { useCoarsePointer } from '@/lib/input-capabilities';
import { useEscapeLayer, ESCAPE_LAYER } from '@/lib/escape-layer';
import { useCloseOnPhoneBack } from '@/lib/close-on-back';
import { useSurfaceDocument } from '@/lib/surface';
import { bringIntoRow, useScrollMore } from '@/lib/scroll-more';
import { cn } from '@/lib/utils';
import { formatTask, taskTokens, TASK_TRIGGERS, SKILL_TRIGGERS } from './wire';
import { parseDocument, draftDocument, type AutomationBadge } from './document';
import { useDraftStore } from '@/features/forms/draft-store';
import { draftPlaceholder } from './draft-placeholder';
import { atomSurface, labelView, type LabelProps } from './atom-surface';
import {
  EDITOR_FRAME_CLASS,
  EDITOR_INPUT_CLASS,
  EDITOR_SCROLL_CLASS,
  LABEL_LAYER_CLASS,
  editorMaxHeight,
  isAttachmentPaste,
  isEditorLong,
  resolveEnterAction,
} from './editor-surface';
import { projectInput } from './input-ownership';
import { documentUpdate, historyStartedOver } from './document-update';
import { contentPieces, keepCopy, keptAnswer, piecesContent } from './clip';
import { piecesClip, putClip, readPieces } from '@/lib/clipboard';
import { afterAtom, changeInputDraft, currentInputDraftDocument, currentInputDraftValues, labelContent, readInputDraftValues, registerCoordinatorField } from './draft';
import { VOICE_TRANSACTION } from '@/features/reader/VoiceInput';
import { resolveReference, taskAtAddress } from '@/domain/tasks';
import { skillsUnverified, type SkillCatalog } from './skills';
import { SNIPPET_MARK, SNIPPET_MARKS, type Snippet } from '@alpacawork/contract';
import { callsSnippet, categoriesOf, ENDS_STATEMENT, findSnippets, inUseOrder } from '@/domain/snippets';
import { SNIPPET_COLUMNS, SnippetFace, useSnippetExample } from '@/features/snippets/SnippetFace';
import { useConversation, type FocusAt } from '../coordinator';
import { useSnippetMarks, useSnippets } from '@/data/snippets';
import { openSettings } from '@/state/dialog-store';
import { beginPlaceholders, snippetPlaceholderKeys } from './snippet-placeholders';
import { choose, sideways } from './insert-choice';
import { ProjectTile } from '@/components/ui/project-tile';
import { UseMark } from '@/components/ui/use-mark';
import { pressOpensRow } from '@/features/tree/row-press';

/** A label's own way out: the × on it, or its card's Remove. */
const removeLabel = (editor: LabelProps['editor'], getPos: LabelProps['getPos']) => {
  const pos = getPos();
  if (pos !== undefined) editor.chain().focus().deleteRange({ from: pos, to: pos + 1 }).run();
};
/** What a # or / does not start a list after: it is the end of a word, a path or an address. */
const INSIDE_WORD = /[A-Za-z0-9_./\\:$#@-]/;

function TaskBadge({ node, editor, getPos }: LabelProps) {
  return <TaskLabelView id={String(node.attrs.id)} title={String(node.attrs.title)} remove={() => removeLabel(editor, getPos)} />;
}
function ReplyBadge({ node, editor, getPos }: LabelProps) {
  return <ReplyLabelView id={String(node.attrs.id)} answeredAt={String(node.attrs.answeredAt)} remove={() => removeLabel(editor, getPos)} />;
}
function AnswerBadge({ node, editor, getPos }: LabelProps) {
  return <AnswerLabelView
    task={String(node.attrs.task)}
    question={String(node.attrs.question)}
    n={String(node.attrs.n)}
    name={String(node.attrs.name)}
    answer={String(node.attrs.answer)}
    remove={() => { if (getPos() !== undefined) slideChips(); removeLabel(editor, getPos); }}
  />;
}
/** The automation the draft is about: its face and its own way out. */
function AutomationBadgeLabel({ node, editor, getPos }: LabelProps) {
  return <AutomationLabelView {...node.attrs as AutomationBadge} remove={() => removeLabel(editor, getPos)} />;
}
const SkillAvailability = createContext<SkillCatalog | null>(null);
function SkillBadge({ node }: LabelProps) {
  return <SkillLabelView name={String(node.attrs.name)} catalog={useContext(SkillAvailability)} />;
}
const atom = { group: 'inline', inline: true, atom: true, selectable: false, draggable: false } as const;
function labelNode(name: string, attrs: Record<string, unknown>, view: Parameters<typeof labelView>[0], text: (attrs: Record<string, any>) => string) {
  return Node.create({ name, ...atom,
    addAttributes: () => Object.fromEntries(Object.entries(attrs).map(([key, value]) => [key, { default: value, rendered: false }])),
    // A label is drawn by its view and read back from the clipboard only through `readPieces` (editor/clip.ts): no
    // HTML is parsed into a label, so nothing pasted is taken for one unchecked.
    renderHTML: ({ node }) => ['span', { 'data-editor-label': name }, text(node.attrs)],
    renderText: ({ node }) => text(node.attrs), addNodeView: () => labelView(view, node => text(node.attrs)),
  });
}
const TaskLabel = labelNode('taskLabel', { id: '', title: '' }, TaskBadge, a => formatTask(a.id, a.title));
const AnswerLabel = labelNode('answerLabel', { question: '', task: '', n: '', name: '', answer: '' }, AnswerBadge, a => `${a.task} ${a.answer}`);
const ReplyNode = labelNode('replyLabel', { id: '', answeredAt: '' }, ReplyBadge, () => '');
const SkillLabel = labelNode('skillLabel', { name: '', invocation: '/' }, SkillBadge, a => `${a.invocation}${a.name}`);
const AutomationNode = labelNode('automationLabel', { id: '', name: '', run: null }, AutomationBadgeLabel, a => a.id);

export const composing = (event: KeyboardEvent, view?: EditorView) => !!view?.composing || isComposingKey(event);
// Tiptap's Mac Ctrl+A/E move to the textblock's ends, skipping hardBreaks.
// Keep its platform detection and other editing keys, but let the browser own
// native line navigation, including soft wraps and inline labels.
const inputKeymap = extensions.Keymap.extend({
  addKeyboardShortcuts() {
    const shortcuts = { ...this.parent?.() };
    delete shortcuts['Ctrl-a'];
    delete shortcuts['Ctrl-e'];
    return shortcuts;
  },
});
const autoKey = new PluginKey<{ pos: number; text: string; cursor: number } | null>('typed-task');
/** The input's last change was a paste. */
const pastedKey = new PluginKey<boolean>('pasted');
function typedTasks(lookup: (id: string) => { id: string; title: string } | undefined) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reverted: string | null = null;
  const convert = (view: EditorView) => {
    if (view.isDestroyed || view.composing || !view.state.selection.empty || !view.editable) return;
    const { state } = view, { $from } = state.selection;
    // Prefix from the document root preserves quote/fence state across paragraphs.
    // Inline labels stay opaque, as in the document's send-time projection.
    const before = state.doc.textBetween(0, $from.pos, '\n', '\ufffc');
    if (before === reverted) return;
    // Conversion requires a bare ID ending one UTF-16 unit before the caret.
    // With no such suffix, skip the full lexer; candidates still need its
    // paragraph-spanning quote, fence and URL rules below.
    if (!/[TtＴｔPpＰｐ][0-9０-９]+[\s\S]$/.test(before)) return;
    const match = taskTokens(before, lookup).at(-1);
    if (!match || match.to !== before.length - 1 || match.to - match.from !== match.text.length) return;
    const task = lookup(match.id);
    if (!task) return;
    const end = $from.pos - 1, start = end - match.text.length;
    const tr = state.tr.replaceWith(start, end, state.schema.nodes.taskLabel!.create({ id: task.id, title: task.title }));
    view.dispatch(tr.setMeta(autoKey, { pos: start, text: match.text, cursor: tr.selection.from }));
  };
  return Extension.create({ name: 'typedTasks', priority: 1100,
    addProseMirrorPlugins: () => [new Plugin({ key: autoKey,
      state: { init: () => null, apply: (tr, prior) => tr.getMeta(autoKey) ?? (tr.docChanged || tr.selectionSet ? null : prior) },
      view: () => ({ update: (view, prior) => {
        if (view.state.doc.eq(prior.doc) || view.state.tr.getMeta(autoKey)) return;
        clearTimeout(timer);
        // Typing makes a label by ID format; a paste keeps its own pieces.
        if (!pastedKey.getState(view.state)) timer = setTimeout(() => convert(view), 60);
      }, destroy: () => clearTimeout(timer) }),
    }), new Plugin({ key: pastedKey,
      state: { init: () => false, apply: (tr, prior) => tr.getMeta('uiEvent') === 'paste' || (!tr.docChanged && prior) } })],
    addKeyboardShortcuts: () => ({ Backspace: ({ editor }) => {
      const last = autoKey.getState(editor.state);
      if (!last || !editor.state.selection.empty || editor.state.selection.from !== last.cursor) return false;
      const tr = editor.state.tr.replaceWith(last.pos, last.pos + 1, editor.state.schema.text(last.text));
      const restored = tr.doc.resolve(last.pos + last.text.length + (last.cursor - last.pos - 1));
      reverted = tr.doc.textBetween(0, restored.pos, '\n', '\ufffc');
      editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, last.pos + last.text.length + (last.cursor - last.pos - 1))));
      return true;
    } }),
  });
}

/** A # item is a task, or a project (`project`), drawn in the row of project labels on top of the list. */
type Item = { id: string; label: ReactNode; apply: (editor: Editor, range: { from: number; to: number }) => void; project?: { name: string }; snippet?: Snippet };
type MenuKind = 'task' | 'skill' | 'snippet';
/** What a list holds. The ; list: the categories of what is typed, and the one it is narrowed to (null: all). */
type Found = { items: Item[]; skillLimitReached?: boolean; categories?: string[]; category?: string | null };
/** `index` is -1 while nothing is chosen, so Enter is the input's. `called`: its mark is first or after a space. */
type Menu = Found & { key: PluginKey; kind: MenuKind; query: string; called: boolean; index: number; pick: (item: Item) => void };
/** Whether an open list is being chosen from, so the keys are its; one only offering is the input's to write past. */
const chosenFrom = (menu: Menu | null): menu is Menu => !!menu && (menu.called || menu.index >= 0);
/**
 * A list's mark: what it does not open after, and whether it is also punctuation (`;`). A punctuation mark set off by a
 * space, or first, calls the list as the others do. Right after a word it is only offered: it chooses nothing until what
 * calls an item is typed or a row moved to. What matches nothing opens no list. Its query runs on past spaces, to the
 * caret: a text's own start has them.
 */
const MARKS: Record<MenuKind, { notAfter: RegExp; punctuation: boolean }> = { task: { notAfter: INSIDE_WORD, punctuation: false },
  skill: { notAfter: INSIDE_WORD, punctuation: false }, snippet: { notAfter: ENDS_STATEMENT, punctuation: true } };
/** What stands right before `at`: a line break is one, a label is opaque. */
const justBefore = (doc: EditorView['state']['doc'], at: number) =>
  doc.textBetween(Math.max(0, at - 1), at, '\n', node => node.type.name === 'hardBreak' ? '\n' : '\ufffc');
const firstChoice = ({ kind, items, query, called, kept }: Pick<Menu, 'kind' | 'items' | 'query' | 'called'> & { kept?: string }) => {
  // The best match leads the ; list as its key is typed, so what led it before is not kept.
  if (!MARKS[kind].punctuation) return choose(items, query, kept);
  const first = items[0]?.snippet;
  return first && (called || query && callsSnippet(first, query)) ? 0 : -1;
};
const toCaret: typeof findSuggestionMatch = ({ char, $position }) => {
  const text = $position.nodeBefore?.isText && $position.nodeBefore.text || '', at = text.lastIndexOf(char);
  return at < 0 ? null : { range: { from: $position.pos - text.length + at, to: $position.pos }, query: text.slice(at + 1), text: text.slice(at) };
};
const fold = (s: string) => s.normalize('NFKC').toLowerCase();
function suggestions(kind: MenuKind, char: string, find: (query: string, called: boolean, category: string | null, doc: EditorView['state']['doc']) => Found | null, show: (menu: Menu | null) => void, current: () => Menu | null) {
  const key = new PluginKey(`${kind}-${char}`);
  return Extension.create({ name: `${kind}-${char}`, addProseMirrorPlugins() {
    return [Suggestion<Item>({ editor: this.editor, char, pluginKey: key, allowedPrefixes: null, ...MARKS[kind].punctuation ? { allowSpaces: true, findSuggestionMatch: toCaret } : {},
      // A full-width mark is in no code.
      allow: ({ state, range }) => char === '；' || !MARKS[kind].notAfter.test(state.doc.textBetween(Math.max(0, range.from - 1), range.from, '\n', '\ufffc')),
      items: () => [], command: ({ editor, range, props }) => props.apply(editor, range),
      render: () => {
        // Another mark's list, opened further on, is not this one's to close.
        const hide = () => { if (current()?.key === key) show(null); };
        const open = (p: { editor: Editor; range: { from: number }; query: string; command: (item: Item) => void }, before: Menu | null) => {
          const called = !/\S/.test(justBefore(p.editor.state.doc, p.range.from)), found = find(p.query, called, before?.category ?? null, p.editor.state.doc);
          if (!found) return hide();
          const menu = { kind, query: p.query, called, ...found };
          show({ ...menu, key, index: firstChoice({ ...menu, kept: before?.items[before.index]?.id }), pick: item => p.command(item) });
        };
        return { onStart: p => open(p, null), onUpdate: p => open(p, current()?.key === key ? current() : null),
        onExit: hide, onKeyDown: ({ event, view }) => {
          const menu = current(); if (menu?.key !== key || composing(event, view)) return false;
          if (event.key === 'Escape') { exitSuggestion(view, key); show(null); return true; }
          if (!menu.items.length) return false;
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { show({ ...menu, index: event.key === 'ArrowDown' ? (menu.index + 1) % menu.items.length : (Math.max(menu.index, 0) - 1 + menu.items.length) % menu.items.length }); return true; }
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            const step = event.key === 'ArrowRight' ? 1 : -1;
            // Along the ; list's categories; before the first one ← is the caret's, as both are where the mark is punctuation.
            if (menu.categories?.length && menu.called) {
              const all = [null, ...menu.categories], at = all.indexOf(menu.category ?? null) + step;
              if (at < 0) return false;
              const found = find(menu.query, menu.called, all[Math.min(at, all.length - 1)]!, view.state.doc);
              if (found) show({ ...menu, ...found, index: firstChoice({ ...menu, ...found }) }); return true;
            }
            const index = sideways(menu.items, menu.index, step);
            if (index === null) return false;
            show({ ...menu, index }); return true;
          }
          if (event.key === 'Tab' && menu.index >= 0) { menu.pick(menu.items[menu.index]!); return true; }
          return false;
        } };
      },
    })];
  } });
}
/**
 * What the input's #, / and ; buttons have under way in an editor: the list now open and how to close it, and the mark the
 * button that opened it typed. Pressing a button again takes that mark back with its list, while the document is as the
 * button left it; a list closed any other way leaves the mark in the input.
 */
type Triggered = { list?: { kind: MenuKind; close: () => void }; typed?: { doc: EditorView['state']['doc']; from: number; to: number } };
const triggered = new WeakMap<Editor, Triggered>();
function triggerState(editor: Editor): Triggered {
  let state = triggered.get(editor);
  if (!state) triggered.set(editor, state = {});
  return state;
}
const triggerKind = (char: string): MenuKind => char === '#' ? 'task' : char === '/' ? 'skill' : 'snippet';
/** Takes out the mark a button typed. Later than its list's close: that is told from within the editor's update. */
function takeBackMark(editor: Editor, typed: Triggered['typed']) {
  if (typed) queueMicrotask(() => { if (!editor.isDestroyed && editor.state.doc === typed.doc) editor.commands.deleteRange(typed); });
}
const insert = (type: string, attrs: Record<string, unknown>) => (editor: Editor, range: { from: number; to: number }) => editor.chain().focus().insertContentAt(range, labelContent(type, attrs)).run();

/** A script written without spaces: one before the mark, between two such characters, only set it off. */
const UNSPACED = /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\u3001-\u303f\uff01-\uff60] [\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\u3001-\u303f\uff01-\uff60]/u;
/** A snippet goes in as its own words, its lines kept, to be read and changed before it is sent. */
const insertSnippet = ({ text }: Snippet) => (editor: Editor, { from, to }: { from: number; to: number }) => {
  const start = UNSPACED.test(editor.state.doc.textBetween(Math.max(0, from - 2), from, '\n', '\ufffc') + text) ? from - 1 : from;
  editor.chain().focus().insertContentAt({ from: start, to },
    text.split('\n').flatMap((line, at): JSONContent[] => [...at ? [{ type: 'hardBreak' }] : [], ...line ? [{ type: 'text', text: line }] : []]))
    .command(({ tr }) => { beginPlaceholders(tr, { from: start, to: tr.selection.to }); return true; }).run();
};

export type TriggerChar = '#' | '/' | typeof SNIPPET_MARK;
export type LabelEditorHandoff = {
  focus: boolean;
  selection?: number;
  focusAt?: true | FocusAt;
  trigger?: TriggerChar;
};
export type LabelEditorProps = {
  draftKey: string;
  catalog: SkillCatalog;
  onSend: () => void;
  disabled: boolean;
  attaching: boolean;
  tall: boolean;
  placeholder: string;
  onLong: (long: boolean) => void;
  editorRef: React.RefObject<Editor | null>;
  partial?: { at: number; text: string };
  initialHandoff?: LabelEditorHandoff | null;
  onHandoffConsumed?: () => void;
};

export function LabelEditor({ draftKey, catalog, onSend, disabled, attaching, tall, placeholder, onLong, editorRef, partial, initialHandoff, onHandoffConsumed }: LabelEditorProps) {
  const { t } = useTranslation('ui');
  const workspace = useWorkspaceStore();
  const readIndex = () => {
    const { tasks, info } = workspace.getState();
    return taskIndex(tasks, info.counts.children);
  };
  // Projects, in their menu's order. With one, every task is its: its row is drawn only once what is typed names it.
  const projects = useProjects();
  const [menu, setMenu] = useState<Menu | null>(null), menuRef = useRef<Menu | null>(null);
  // The task suggestions follow the detail panel only while their menu is being read.
  const viewing = useCurrentReader(reader => menu?.kind === 'task' ? reader.task : null);
  // Read once the person turns to the coordinator, as its skills are, not with the page.
  const snippets = useSnippets(useConversation(state => state.engaged)), saved = snippets.data?.snippets;
  const open = useConversation(state => state.open);
  const example = useSnippetExample();
  const latest = useRef({ saved, example, projects, catalog, draftKey, onSend, onLong, placeholder, disabled, attaching, partial });
  latest.current = { saved, example, projects, catalog, draftKey, onSend, onLong, placeholder, disabled, attaching, partial };
  const synced = useRef<{ editor: Editor; key: string } | null>(null);
  // Last canonical serialized doc reflected in this editor. Updating it right before our own write lets the
  // synchronous store subscriber distinguish self-writes from external updates without a separate flag.
  const lastSyncedDoc = useRef<string | undefined>(undefined);
  // What the ; list saw is written as it closes, so its dots stay while it is open.
  const marks = useSnippetMarks();
  const show = (m: Menu | null) => {
    const was = menuRef.current, field = editorRef.current;
    if (m?.kind !== 'snippet') marks.close();
    menuRef.current = m; setMenu(m);
    if (!field) return;
    const state = triggerState(field);
    state.list = m ? { kind: m.kind, close: () => { exitSuggestion(field.view, m.key); show(null); } } : undefined;
    if (was && !m) state.typed = undefined;
  };
  // What was typed narrows the list. The projects lead it, as a row of their labels; of the tasks left, the one
  // the detail panel shows comes first, then the rest in their order.
  const projectItems = (query: string): Item[] => {
    const foldedQuery = fold(query);
    return !query && latest.current.projects.length < 2 ? [] : latest.current.projects
      .filter(project => fold(`${project.id} ${project.title}`).includes(foldedQuery)).map(project => ({ id: project.id, project: { name: project.title },
        apply: insert('taskLabel', { id: project.id, title: project.title }),
        label: <><ProjectTile name={project.title} color={project.color} size={16} /><span dir="auto" className="max-w-[9em] truncate">{project.title}</span></> }));
  };
  const taskItems = (query: string): Item[] => {
    const foldedQuery = fold(query), selected = currentReader().task;
    return [...projectItems(query), ...[...readIndex().byId.values()].filter(task => task.kind !== 'project' && fold(`${task.id} ${task.title}`).includes(foldedQuery)).sort((a, b) => Number(b.id === selected) - Number(a.id === selected) || Number(!!userTurn(b.ball)) - Number(!!userTurn(a.ball)) || Number(b.id.slice(1)) - Number(a.id.slice(1))).slice(0, 12).map(task => {
      return { id: task.id, apply: insert('taskLabel', { id: task.id, title: task.title }), label: <><TaskIcon task={task} className="size-4" /><span className="flex-none text-muted">{task.id}</span><span className="min-w-0 flex-1 truncate">{task.title}</span></> };
    })];
  };
  const skillItems = (query: string, doc: EditorView['state']['doc']): Found => {
    const { catalog } = latest.current;
    let selected = 0;
    if (catalog.skillLimit !== undefined) {
      doc.descendants(node => { if (node.type.name === SkillLabel.name) selected++; });
      if (selected >= catalog.skillLimit) return { items: [], skillLimitReached: true };
    }
    const foldedQuery = fold(query);
    const items = (catalog.status === 'ready' ? catalog.skills : []).filter(skill => fold(`${skill.name} ${skill.description}`).includes(foldedQuery)).map(skill => ({ id: skill.name, apply: insert('skillLabel', skill), label: <><span className="flex flex-none items-center gap-1.5 font-medium"><UseMark kind="skill" />{skill.name}</span><span className="min-w-0 flex-1 truncate text-muted">{skill.description}</span></> }));
    return { items, skillLimitReached: false };
  };
  const foundSnippets = (query: string, called: boolean, wanted: string | null): Found | null => {
    const { saved, example } = latest.current, all = findSnippets(saved?.length === 0 ? [example] : inUseOrder(saved ?? []), query, !called), named = categoriesOf(all);
    // Punctuation to whoever has saved nothing, and to a sentence that goes on.
    if (called ? query && !all.length : !saved?.length || !all.length) return null;
    // Narrowed to a category that holds nothing of what is typed, the list is all of it again.
    const category = wanted !== null && named.includes(wanted) ? wanted : null;
    return { categories: category !== null || named.length > 1 ? named : [], category, items: all.filter(each => category === null || each.category === category).map(snippet => ({ id: snippet.id, snippet,
      // Counted before it goes in: putting it in closes the list, and that writes what the list saw.
      apply: (editor, range) => { if (snippet !== example) marks.used(snippet.id); insertSnippet(snippet)(editor, range); },
      label: <><SnippetFace snippet={snippet} shown={marks.shown} />{snippet === example && <span data-snippet-example className="flex-none text-xs text-muted">{t('input.snippetExampleMark')}</span>}</> })) };
  };
  const narrowTo = (menu: Menu, category: string | null) => {
    const found = foundSnippets(menu.query, menu.called, category);
    show(found && { ...menu, ...found, index: firstChoice({ ...menu, ...found }) });
  };
  useEffect(() => {
    const current = menuRef.current;
    if (current?.kind === 'snippet') narrowTo(current, current.category ?? null);
  }, [saved]);
  useEffect(() => {
    const current = menuRef.current;
    if (editor && current?.kind === 'skill') show({ ...current, ...skillItems(current.query, editor.state.doc), index: 0 });
  }, [catalog]);
  useEffect(() => {
    const current = menuRef.current;
    if (current?.kind === 'task') { const items = taskItems(current.query); show({ ...current, items, index: choose(items, current.query) }); }
  }, [viewing]);
  const at = useSurfaceDocument();
  const copyOut = (view: EditorView, event: ClipboardEvent, cut: boolean) => {
    if (view.state.selection.empty || !event.clipboardData) return false;
    const content = view.state.selection.content().content.toJSON() as JSONContent[];
    const { pieces, answers } = contentPieces(content);
    putClip(event.clipboardData, piecesClip(pieces, keepCopy(answers)));
    event.preventDefault();
    if (cut && view.editable) view.dispatch(view.state.tr.deleteSelection().scrollIntoView().setMeta('uiEvent', 'cut'));
    return true;
  };
  const editor = useEditor({ immediatelyRender: true, editable: !disabled, content: currentInputDraftDocument(draftKey), autofocus: false,
    enableCoreExtensions: { keymap: false },
    extensions: [inputKeymap, StarterKit.configure({ heading: false, bold: false, italic: false, strike: false, code: false, codeBlock: false, blockquote: false, bulletList: false, orderedList: false, listItem: false, listKeymap: false, horizontalRule: false, link: false, underline: false, dropcursor: false, gapcursor: false, trailingNode: false }),
      TaskLabel, AnswerLabel, SkillLabel, ReplyNode, AutomationNode,
      Extension.create({ name: 'atomSurface', addProseMirrorPlugins() { const editor = this.editor; return [new Plugin({ view: view => {
        const surface = atomSurface(editor, view);
        return { update: () => surface.schedule(), destroy: () => surface.disconnect() };
      } })]; } }),
      Mark.create({name:READER_OPERATION_MARK,inclusive:false,parseHTML:()=>[],renderHTML:()=>['span',0]}),
      draftPlaceholder(() => latest.current.placeholder),
      typedTasks(id => resolveReference(id, readIndex())),
      Extension.create({ name: 'deleteBadge', priority: 1000, addKeyboardShortcuts: () => ({
        Backspace: ({ editor }) => {
          const { selection } = editor.state;
          if (editor.view.composing || !selection.empty || !selection.$from.nodeBefore?.isAtom || selection.$from.nodeBefore.isText) return false;
          return editor.commands.deleteRange({ from: selection.from - 1, to: selection.from });
        },
        Delete: ({ editor }) => {
          const { selection } = editor.state;
          if (editor.view.composing || !selection.empty || !selection.$from.nodeAfter?.isAtom || selection.$from.nodeAfter.isText) return false;
          return editor.commands.deleteRange({ from: selection.from, to: selection.from + 1 });
        },
      }) }),
      ...TASK_TRIGGERS.map(char => suggestions('task', char, query => ({ items: taskItems(query) }), show, () => menuRef.current)),
      ...SKILL_TRIGGERS.map(char => suggestions('skill', char, (query, _called, _category, doc) => skillItems(query, doc), show, () => menuRef.current)),
      ...SNIPPET_MARKS.map(char => suggestions('snippet', char, foundSnippets, show, () => menuRef.current)),
      snippetPlaceholderKeys(() => chosenFrom(menuRef.current)),
      Extension.create({ name: 'voicePreview', addProseMirrorPlugins: () => [new Plugin({ props: { decorations: state => {
        const partial = latest.current.partial;
        if (!partial?.text) return null;
        const pos = Math.max(1, Math.min(partial.at, state.doc.content.size - 1));
        return DecorationSet.create(state.doc, [Decoration.widget(pos, view => {
          const span = view.dom.ownerDocument.createElement('span'); span.textContent = partial.text;
          span.dataset.voicePartial = ''; span.setAttribute('role', 'status'); span.className = 'text-muted'; return span;
        }, { side: -1, key: partial.text })]);
      } } })] }),
      Extension.create({ name: 'atomTextInput', addProseMirrorPlugins: () => [new Plugin({ props: { handleTextInput: (view, _from, to, text) => {
        if (!(view.state.selection instanceof NodeSelection) || !view.state.selection.node.isAtom) return false;
        view.dispatch(view.state.tr.insertText(text, to)); return true;
      } } })] }),
    ],
    editorProps: {
      // Copying and pasting go through the one clipboard (lib/clipboard.ts): out, the selection's labels as references;
      // in, references looked up here. Files and a text long enough to be kept as one are the input's attachments.
      handleDOMEvents: { copy: (view, event) => copyOut(view, event, false), cut: (view, event) => copyOut(view, event, true) },
      handlePaste: (view, event) => {
        const data = event.clipboardData;
        if (!data) return false;
        // Files, and a text long enough to be kept whole, are the input's attachments (CoordinatorInput's paste) alone.
        // While nothing can be attached (serve out of reach), such a text is written in as text, not lost.
        if (isAttachmentPaste(data, latest.current.attaching)) return true;
        const pieces = readPieces(data, view.dom.ownerDocument);
        if (!pieces) return false;
        const { catalog } = latest.current, index = readIndex();
        const blocks = piecesContent(pieces, address => taskAtAddress(address, index) ?? resolveReference(address, index),
          name => catalog.status === 'ready' ? catalog.skills.find(skill => skill.name === name) : undefined, keptAnswer);
        const fragment = Fragment.fromArray(blocks.map(block => view.state.schema.nodeFromJSON(block)));
        view.dispatch(view.state.tr.replaceSelection(new Slice(fragment, 1, 1)).scrollIntoView().setMeta('uiEvent', 'paste'));
        return true;
      },
      attributes: () => ({ role: 'textbox', 'aria-multiline': 'true', 'aria-label': t('coordinatorCard.sendTo'), 'data-one-input': '', class: EDITOR_INPUT_CLASS }),
      handleKeyDown: (view, event) => {
        // Direct editor props run before suggestion plugins and StarterKit.
        // Enter belongs to the chooser while it is open, including no matches, unless it only offers what it lists.
        const menu = menuRef.current;
        const action = resolveEnterAction(event, composing(event, view), view.dom.ownerDocument, chosenFrom(menu));
        if (action === 'none') return false;
        event.preventDefault();
        if (action === 'choose') {
          if (menu!.items.length) menu!.pick(menu!.items[menu!.index]!);
          return true;
        }
        if (!latest.current.disabled) latest.current.onSend();
        return true;
      },
    },
    onUpdate: ({ editor, transaction }) => {
      // Non-document updates (such as editability changes) and emissions before syncing the current draftKey
      // must never overwrite the canonical draft.
      if (!transaction.docChanged || synced.current?.editor !== editor || synced.current.key !== latest.current.draftKey) return;
      const parsed = parseDocument(editor.getJSON());
      const parsedJson = JSON.stringify(parsed);
      const doc = afterReaderOperationEdit(parsed, transaction.before, transaction.mapping);
      // Record the expected serialized doc before writing so the synchronous store subscriber treats our own
      // accepted edit as already synced; if the store rejects or rewrites it, commitDraft restores the canonical doc.
      lastSyncedDoc.current = doc === parsed ? parsedJson : JSON.stringify(doc);
      changeInputDraft(latest.current.draftKey, () => doc, !!transaction.getMeta(VOICE_TRANSACTION), { before: transaction.before, mapping: transaction.mapping });
      const writtenDoc = currentInputDraftValues(latest.current.draftKey).doc;
      if (doc !== parsed || writtenDoc === undefined || writtenDoc !== parsedJson) {
        commitDraftRef.current();
      }
      latest.current.onLong(isEditorLong(editor.view.dom));
    },
  });
  useLayoutEffect(() => { observeComposition(at); if (editor && !editor.isDestroyed) editor.view.updateRoot(); }, [at, editor]);
  useLayoutEffect(() => { editorRef.current = editor; return () => { editorRef.current = null; }; }, [editor, editorRef]);
  // Toggling editability is not a document edit; suppress Tiptap's default update emission.
  useEffect(() => { if (editor && !editor.isDestroyed) editor.setEditable(!disabled, false); }, [editor, disabled]);
  // The latest swap of the whole input the editor has taken in.
  const swapSeen = useRef<string>(undefined);
  const commitDraft = useCallback(() => {
    if (!editor || editor.isDestroyed) return;
    const { entries } = useDraftStore.getState(), current = entries[draftKey];
    if (!current) return;
    const values = projectInput(entries, draftKey, current.values)!;
    synced.current = { editor, key: draftKey };
    lastSyncedDoc.current = values.doc ?? '';
    const doc = editor.state.schema.nodeFromJSON(draftDocument(values));
    const update = documentUpdate(editor.state, doc);
    if (update) editor.view.dispatch(update.setMeta('preventUpdate', true));
    // Undo goes no further back than the latest swap of the whole input (lifecycle.ts).
    if (values.swapped && values.swapped !== swapSeen.current) {
      swapSeen.current = values.swapped;
      editor.view.dispatch(historyStartedOver(editor.state).setMeta('preventUpdate', true));
    }
  }, [editor, draftKey]);
  const commitDraftRef = useRef(commitDraft);
  commitDraftRef.current = commitDraft;
  // The folded input keeps its editor and caret detached. Its preview draws the draft directly.
  // Commands that use the detached caret and the focus handoff commit the latest draft through this same registration.
  useLayoutEffect(() => {
    if (editor && !editor.isDestroyed) return registerCoordinatorField(editor.view.dom, commitDraft);
  }, [editor, commitDraft, at]);
  // The editor alone owns syncing external canonical draft updates, without redrawing React on its own keystrokes.
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const syncedToKey = () => synced.current?.editor === editor && synced.current.key === draftKey;
    if (editor.view.dom.isConnected || !syncedToKey()) commitDraft();
    return useDraftStore.subscribe(state => {
      if (editor.isDestroyed) return;
      const needsKeySync = !syncedToKey();
      if (!editor.view.dom.isConnected && !needsKeySync) return;
      const { doc: next = '', swapped } = readInputDraftValues(state.entries, draftKey);
      // A swap can leave the words as they were (the same request put in again), and still counts.
      if (needsKeySync || next !== lastSyncedDoc.current || swapped && swapped !== swapSeen.current) commitDraft();
    });
  }, [editor, commitDraft, draftKey, open, at]);
  const labelLayer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (editor && labelLayer.current) return atomSurface(editor).connect(labelLayer.current); }, [editor, at]);
  const handoffApplied = useRef(false);
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || !initialHandoff || handoffApplied.current) return;
    handoffApplied.current = true;
    const endPos = Math.max(1, editor.state.doc.content.size - 1);
    const clampPos = (pos: number) => Math.max(1, Math.min(pos, endPos));
    const targetFrom = () => {
      if (initialHandoff.selection !== undefined) return clampPos(initialHandoff.selection);
      if (initialHandoff.focusAt) return initialHandoff.focusAt === true ? endPos : clampPos(afterAtom(editor, initialHandoff.focusAt) ?? endPos);
      return endPos;
    };
    if (initialHandoff.trigger) {
      editor.commands.setTextSelection(targetFrom());
      typeTrigger(editor, initialHandoff.trigger);
    } else if (initialHandoff.focus) {
      // Set selection and focus synchronously rather than via Tiptap's focus() command,
      // which schedules a deferred requestAnimationFrame(() => view.focus()) that would
      // steal focus if the user moves to another control before the next frame.
      editor.commands.setTextSelection(targetFrom());
      // Rebuild Chromium's native range from ProseMirror selection after replacing the shell element.
      editor.view.dom.ownerDocument.getSelection()?.removeAllRanges();
      editor.view.focus();
    }
    onHandoffConsumed?.();
  }, [editor, initialHandoff, onHandoffConsumed]);
  // Ten lines, or most of the screen made tall; never more than the room the screen's foot gives it (placeFoot).
  useEffect(() => { if (editor && !editor.isDestroyed) { editor.view.dispatch(editor.state.tr); } }, [editor, tall, placeholder, partial?.text, partial?.at]);
  // The list's way to the settings it lists from: the mark that called it, and what was typed after it, go with it.
  const toSettings = (menu: Menu, tab: 'snippets' | 'skills') => {
    // The new ones stay new for Settings, where they can be changed or removed.
    if (tab === 'snippets') marks.unsee();
    closeMenu();
    const to = editor?.state.selection.from;
    if (editor && to !== undefined && menu.called) editor.chain().deleteRange({ from: Math.max(1, to - menu.query.length - 1), to }).run();
    openSettings(tab);
  };
  // Written by finger, the on-screen keyboard leaves the input and its list little to share: an open list takes it, and
  // the input keeps the lines being written.
  const byFinger = useCoarsePointer(), yielding = byFinger && !!menu;
  useLayoutEffect(() => {
    if (yielding && editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.scrollIntoView());
  }, [yielding, editor]);
  const menuName = { task: t('input.tasks'), skill: t('input.skills'), snippet: t('input.snippets') };
  const closeMenu = () => { if (editor && menuRef.current) exitSuggestion(editor.view, menuRef.current.key); show(null); return true; };
  useEscapeLayer(!!menu, ESCAPE_LAYER.input, closeMenu);
  useCloseOnPhoneBack(!!menu, closeMenu);
  const frame = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null);
  // The list is the input's own popup: a press outside it and the words takes the press for itself and closes it, the
  // words (its # or / too) staying as written. It ends here, not by whatever else rewrites the draft. A press that opens
  // a Task in the panel (a list row's, pressOpensRow) is not away: the list follows the panel.
  useEffect(() => {
    if (!menu) return;
    const away = (event: PointerEvent) => {
      // Its own window's nodes too (picture-in-picture), so no instanceof of this window's classes.
      const target = event.target as globalThis.Node | null;
      const opens = !!(target as Partial<globalThis.Element> | null)?.closest && pressOpensRow(target as globalThis.Element);
      // A mark button deals with the open list by its click (typeTrigger).
      const button = !!(target as Partial<globalThis.Element> | null)?.closest?.('[data-input-trigger]');
      if (target && !opens && !button && !list.current?.contains(target) && !frame.current?.contains(target)) closeMenu();
    };
    at.addEventListener('pointerdown', away, true);
    return () => at.removeEventListener('pointerdown', away, true);
  }, [!!menu, at, editor]);
  const [position, setPosition] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    if (!menu || !frame.current) return;
    const view = at.defaultView!;
    const place = () => {
      const box = frame.current!.getBoundingClientRect(), width = Math.min(view.innerWidth - 16, Math.max(box.width, 380));
      const next = { left: Math.max(8, Math.min(box.left, view.innerWidth - width - 8)), bottom: view.innerHeight - box.top + 6, width, maxHeight: Math.max(100, box.top - 16) };
      setPosition(previous => previous.left === next.left && previous.bottom === next.bottom && previous.width === next.width && previous.maxHeight === next.maxHeight ? previous : next);
    };
    place(); view.addEventListener('resize', place); at.addEventListener('scroll', place, true);
    return () => { view.removeEventListener('resize', place); at.removeEventListener('scroll', place, true); };
  }, [!!menu, menu?.items.length, at]);
  const [chipRow, setChipRow] = useState<HTMLDivElement | null>(null);
  const moreChips = useScrollMore(chipRow);
  const showChip = (row: HTMLElement, chip: Element) => {
    const fade = parseFloat(at.defaultView!.getComputedStyle(row).scrollPaddingInlineStart) || 0;
    const clear = Math.min(fade + 4, Math.max(0, (row.clientWidth - chip.getBoundingClientRect().width) / 2));
    bringIntoRow(row, chip, clear);
  };
  useEffect(() => {
    const selected = list.current?.querySelector('[role="option"][aria-selected="true"]');
    if (!selected) return;
    if (chipRow?.contains(selected)) showChip(chipRow, selected);
    selected.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [menu?.index, menu?.kind, chipRow]);
  useEffect(() => {
    const selected = chipRow?.querySelector('[aria-pressed="true"]');
    if (chipRow && selected) showChip(chipRow, selected);
  }, [menu?.category, chipRow]);
  const chipRowProps = {
    ref: setChipRow,
    'data-more': moreChips,
    className: "scroll-more-x flex gap-1.5 overflow-x-auto px-2 py-1 [scrollbar-width:none]",
    onFocus: (event: React.FocusEvent<HTMLDivElement>) => showChip(event.currentTarget, event.target),
  };
  useLayoutEffect(() => {
    const root = editor?.view.dom.closest('[data-label-editor]');
    return () => { if (root) stopChipMotion(root); };
  }, [editor]);

  // The gear that opens the snippets in Settings, as the gear in other heads opens theirs.
  const manage = menu?.kind === 'snippet' && <Button variant="quiet" size="icon" data-manage-snippets aria-label={t('input.snippetsManage')} title={t('input.snippetsManage')}
    onClick={() => toSettings(menu, 'snippets')} className={cn('rounded-inner', byFinger ? 'ml-auto' : '-mr-2')}><Icon name="settings" className="size-3.5" /></Button>;

  return <div ref={frame} className={EDITOR_FRAME_CLASS}>
    <div data-label-editor className={EDITOR_SCROLL_CLASS} style={{ maxHeight: editorMaxHeight(tall, yielding) }}>
      <SkillAvailability value={catalog}><EditorContent editor={editor} className="col-start-1 row-start-1 min-w-0" /></SkillAvailability>
      <div ref={labelLayer} data-label-layer className={LABEL_LAYER_CLASS} />
    </div>
    {menu && createPortal(<div ref={list} role="listbox" aria-label={menuName[menu.kind]} style={position} onMouseDown={e => e.preventDefault()} className={cn('fixed z-(--layer-popover) frame-box-1 frame-lined border-lit-line surface-raised text-sm text-ink shadow-float', menu.kind === 'snippet' ? 'flex flex-col overflow-hidden' : 'overflow-y-auto')}>
      {/* The snippets' head holds the gear's whole 32px circle: 4px clear of the list's edge above and right and of
          the first row below, its name centred on it. By finger the rows take the head's room: the gear stands at the foot. */}
      {!byFinger && <div className={cn('flex flex-none items-center justify-between gap-3 px-2 text-xs text-muted', menu.kind === 'snippet' ? 'pb-1' : 'py-1')}>{menuName[menu.kind]}{manage}</div>}
      {!menu.items.length && (menu.kind === 'skill' && !menu.query && catalog.status === 'ready' && !catalog.skills.length
        ? <div data-no-skills className="flex flex-col items-start gap-2 px-3 py-2">
          <p className="m-0 [word-break:auto-phrase]">{t('input.skillsEmpty')}</p>
          <Button variant="outline" onClick={() => toSettings(menu, 'skills')}>{t('input.skillsAdd')}</Button>
        </div>
        : menu.kind === 'skill' && (menu.skillLimitReached || catalog.status !== 'ready')
        ? <Message tone="caution" size="line" live className="px-3 py-2" title={menu.skillLimitReached ? t('input.skillLimitReached') : skillsUnverified(t, catalog)} />
        : menu.kind === 'snippet' && !saved && !snippets.isError ? <Message tone="waiting" size="line" live className="px-3 py-2" title={t('loading')} />
        : menu.kind === 'snippet' && !saved ? <Message tone="caution" size="line" live className="px-3 py-2" title={t('input.snippetsUnread')} />
        : <Message tone="empty" size="line" live icon="search" className="px-3 py-2" title={t('input.noMatches')} />)}
      {/* The projects lead the list as one row of their labels, scrolled sideways, its far end faded when more follow. */}
      {menu.items.some(item => item.project) && <div className="border-b border-line pb-1">
        <div role="group" aria-label={t('input.projects')} data-project-row {...chipRowProps}>
        {menu.items.map((item, index) => item.project && <button key={item.id} type="button" role="option" aria-selected={index === menu.index} title={item.id} onClick={() => menu.pick(item)}
          className="inline-flex flex-none items-center gap-1.5 rounded-control border border-line min-h-(--control) px-2 py-1 aria-selected:border-muted aria-selected:bg-tint pointer-coarse:min-h-10">{item.label}</button>)}
        </div>
      </div>}
      {/* The ; list's rows scroll between its name and its categories. These stand by the input, so narrowing the list does not move them. */}
      <div className={menu.kind === 'snippet' ? cn('grid max-h-84 min-h-0 overflow-y-auto pointer-coarse:max-h-none', SNIPPET_COLUMNS) : 'contents'}>
      {menu.items.map((item, index) => !item.project && <button key={item.id} type="button" role="option" aria-selected={index === menu.index} onClick={() => menu.pick(item)} className={cn('min-h-(--control) w-full items-center gap-2 rounded-inner px-2 py-1.5 text-left aria-selected:bg-tint pointer-coarse:min-h-11', menu.kind === 'snippet' ? 'col-span-full grid grid-cols-subgrid' : 'flex')}>{item.label}{menu.kind === 'task' && item.id === viewing && <span data-viewing className="flex-none text-xs text-muted">{t('input.viewing')}</span>}</button>)}
      </div>
      {(!!menu.categories?.length || byFinger && manage && !menu.query) && <div className="mt-1 flex flex-none items-center border-t border-line pt-1">
        {!!menu.categories?.length && <div role="group" aria-label={t('input.snippetCategories')} {...chipRowProps} className={cn(chipRowProps.className, 'min-w-0 flex-1')}>
          {[null, ...menu.categories].map(name => <button key={name ?? ''} type="button" dir="auto" aria-pressed={menu.category === name} onClick={() => narrowTo(menu, name)}
            className="max-w-[12em] flex-none truncate rounded-control border border-line px-2 py-1 aria-pressed:border-muted aria-pressed:bg-tab-shown pointer-coarse:min-h-10">{name ?? t('input.snippetsAll')}</button>)}
        </div>}
        {byFinger && manage}
      </div>}
    </div>, at.body)}
  </div>;
}
export function typeTrigger(editor: Editor | null, char: '#' | '/' | typeof SNIPPET_MARK) {
  if (!editor || !editor.isEditable) return;
  const state = triggerState(editor), open = state.list;
  if (open) {
    const typed = state.typed;
    open.close();
    takeBackMark(editor, typed);
    // Its own list open, the button only closes it; another's goes first.
    if (open.kind === triggerKind(char)) editor.commands.focus();
    else queueMicrotask(() => typeTrigger(editor, char));
    return;
  }
  const { from } = editor.state.selection, before = justBefore(editor.state.doc, from);
  editor.chain().focus().insertContent(`${(char === SNIPPET_MARK ? /\S/ : INSIDE_WORD).test(before) ? ' ' : ''}${char}`).run();
  state.typed = { doc: editor.state.doc, from, to: editor.state.selection.from };
}
