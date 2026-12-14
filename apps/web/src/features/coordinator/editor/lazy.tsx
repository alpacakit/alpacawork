import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { Editor } from '@tiptap/react';
import { useTranslation } from 'react-i18next';
import { SNIPPET_MARK } from '@alpacawork/contract';
import { hasCoarsePointer } from '@/lib/input-capabilities';
import { sizeObserver, useSurfaceDocument } from '@/lib/surface';
import { cn } from '@/lib/utils';
import { isComposingKey, observeComposition } from '@/components/ui/composing';
import { Icon } from '@/components/ui/icon';
import { UseMark } from '@/components/ui/use-mark';
import { useProjectMarks } from '@/data/project-marks';
import { taskIndex } from '@/data/queries';
import { useWorkspaceSelector } from '@/data/workspace-store';
import { useDraftStore } from '@/features/forms/draft-store';
import { useViewStore } from '@/state/view-store';
import { useConversation, type FocusAt } from '../coordinator';
import { AUTOMATION_FACE, AnswerLabelText, AutomationLabelText, LabelFace, ProjectLabelText, TaskLabelText, projectFace } from '../LabelFace';
import { LabelPopover, LabelRemove } from '../LabelPopover';
import { ReplyLabel } from '../ReplyLabel';
import { useTaskCard } from '../TaskCard';
import { draftDocument, hasInlineContent, type Document, type Inline } from './document';
import { afterAtom, changeInputDraft, currentInputDraftValues, readInputDraftValues, registerCoordinatorField } from './draft';
import { skillStanding, skillsUnverified, type SkillCatalog } from './skills';
import { formatTask } from './wire';
import type { LabelEditorProps } from './LabelEditor';

export type TriggerChar = '#' | '/' | typeof SNIPPET_MARK;
export type LabelEditorModule = typeof import('./LabelEditor');

/** Same deferred-module handle contract as lib/lazy-surface.tsx (cached load, retry on failure). */
export type LazyModuleHandle<T> = {
  load: (again?: string) => Promise<T>;
  peek: () => T | undefined;
};

export type PreloadableSurface = {
  preload: () => Promise<unknown>;
  loaded: () => boolean;
};

function defineLazyModule<T>(importer: () => Promise<T>): LazyModuleHandle<T> {
  let resolved: T | undefined;
  let pending: Promise<T> | null = null;
  const load = (again?: string): Promise<T> => {
    if (resolved !== undefined) return Promise.resolve(resolved);
    if (!again && pending) return pending;
    const request = (again ? (import(/* @vite-ignore */ again) as Promise<T>) : importer()).then(
      mod => { resolved = mod; pending = null; return mod; },
      error => { if (pending === request) pending = null; throw error; },
    );
    pending = request;
    return request;
  };
  return { load, peek: () => resolved };
}

export const editorModule = defineLazyModule<LabelEditorModule>(() => import('./LabelEditor'));

export const editorSurface: PreloadableSurface = {
  preload: () => editorModule.load(),
  loaded: () => editorModule.peek() !== undefined,
};

function startPreload(surface: PreloadableSurface) {
  if (!surface.loaded()) void surface.preload().catch(() => {});
}

/** Intent-based preloading props matching lib/lazy-surface.tsx's preloadOnIntent. */
export function preloadEditorOnIntent() {
  const trigger = () => startPreload(editorSurface);
  return { onPointerEnter: trigger, onFocus: trigger, onPointerDown: trigger } as const;
}

const HINT_LABEL_TYPES = new Set<Inline['type']>(['taskLabel', 'replyLabel', 'automationLabel']);
const PLACEHOLDER_CLASS = 'relative before:pointer-events-none before:absolute before:inset-x-0 before:truncate before:text-soft before:content-[attr(data-placeholder)]';
const SURFACE_CLASS = 'ProseMirror col-start-1 row-start-1 min-w-0 min-h-control-md px-4 pt-3 pb-1 text-base outline-none narrow:px-5.5 narrow:pt-4 pointer-coarse:px-5.5 pointer-coarse:pt-4';

const enterBreaksLine = (at: globalThis.Document) => at.defaultView ? hasCoarsePointer(at.defaultView) : false;

function scheduleIdle(view: Window | null, run: () => void): () => void {
  if (view && typeof view.requestIdleCallback === 'function') {
    const id = view.requestIdleCallback(run, { timeout: 2000 });
    return () => view.cancelIdleCallback(id);
  }
  const timer = setTimeout(run, 150);
  return () => clearTimeout(timer);
}

type ShellHandoff = {
  focus: boolean;
  selection?: { from: number; to: number };
  focusAt?: true | FocusAt;
  trigger?: TriggerChar;
};

/**
 * Parses the lightweight contentEditable DOM back into the canonical Document while computing the exact ProseMirror
 * selection offsets in a single walk. Label atoms are read from `labels` by `data-shell-label` index so their visual
 * text never leaks into plain text.
 */
function readShellState(root: HTMLElement, labels: readonly Inline[]): { doc: Document; selection?: { from: number; to: number } } {
  const sel = root.ownerDocument.getSelection();
  const hasRange = !!sel && sel.rangeCount > 0 && root.contains(sel.getRangeAt(0).startContainer);
  const range = hasRange ? sel.getRangeAt(0) : null;
  let fromPos: number | undefined;
  let toPos: number | undefined;

  // Build paragraph blocks from root's children. Browsers may place raw text/br directly under root or inside p/div.
  const blocks: globalThis.Node[][] = [];
  let loose: globalThis.Node[] = [];
  const flushLoose = () => { if (loose.length) { blocks.push(loose); loose = []; } };
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === 1) {
      const el = child as HTMLElement;
      if (el.hasAttribute('data-shell-hint')) continue;
      if (el.tagName === 'P' || el.tagName === 'DIV') {
        flushLoose();
        blocks.push([el]);
        continue;
      }
    }
    loose.push(child);
  }
  flushLoose();
  if (!blocks.length) blocks.push([]);

  let pos = 0;
  const paragraphs: Document['content'][number][] = [];

  const checkBoundary = (container: globalThis.Node, index: number, at: number) => {
    if (!range) return;
    if (range.startContainer === container && range.startOffset === index) fromPos = at;
    if (range.endContainer === container && range.endOffset === index) toPos = at;
  };

  const walkInlineContainer = (container: globalThis.Node, items: Inline[]) => {
    const children = Array.from(container.childNodes);
    // Ignore a single trailing <br> browser placeholder at the end of a block.
    let effectiveLen = children.length;
    if (effectiveLen > 0) {
      const last = children[effectiveLen - 1]!;
      if (last.nodeType === 1 && (last as HTMLElement).tagName === 'BR') effectiveLen -= 1;
    }
    for (let i = 0; i < children.length; i++) {
      checkBoundary(container, i, pos);
      const node = children[i]!;
      if (i >= effectiveLen) continue;
      if (node.nodeType === 3) {
        const text = node.textContent ?? '';
        if (range) {
          if (range.startContainer === node) fromPos = pos + Math.min(range.startOffset, text.length);
          if (range.endContainer === node) toPos = pos + Math.min(range.endOffset, text.length);
        }
        if (text) {
          const prev = items[items.length - 1];
          if (prev?.type === 'text' && !prev.marks?.length) prev.text += text;
          else items.push({ type: 'text', text });
          pos += text.length;
        }
      } else if (node.nodeType === 1) {
        const el = node as HTMLElement;
        if (el.hasAttribute('data-shell-hint')) continue;
        if (el.hasAttribute('data-shell-label')) {
          const idx = Number(el.dataset.shellLabel);
          const original = labels[idx];
          if (original) {
            const after = pos + 1;
            if (range) {
              if (el.contains(range.startContainer)) fromPos = after;
              if (el.contains(range.endContainer)) toPos = after;
            }
            items.push(original);
            pos = after;
          }
        } else if (el.tagName === 'BR') {
          items.push({ type: 'hardBreak' });
          pos += 1;
        } else {
          walkInlineContainer(el, items);
        }
      }
    }
    checkBoundary(container, children.length, pos);
  };

  for (let b = 0; b < blocks.length; b++) {
    const blockNodes = blocks[b]!;
    pos += 1; // paragraph opening token
    const items: Inline[] = [];
    if (blockNodes.length === 1 && blockNodes[0]!.nodeType === 1 && ['P', 'DIV'].includes((blockNodes[0] as HTMLElement).tagName)) {
      const pEl = blockNodes[0] as HTMLElement;
      if (range) {
        const rootIdx = Array.prototype.indexOf.call(root.childNodes, pEl);
        if (rootIdx >= 0) checkBoundary(root, rootIdx, pos);
      }
      walkInlineContainer(pEl, items);
    } else {
      // Loose nodes directly inside root.
      let effectiveLen = blockNodes.length;
      if (effectiveLen > 0) {
        const last = blockNodes[effectiveLen - 1]!;
        if (last.nodeType === 1 && (last as HTMLElement).tagName === 'BR') effectiveLen -= 1;
      }
      for (let i = 0; i < blockNodes.length; i++) {
        const node = blockNodes[i]!;
        const rootIdx = Array.prototype.indexOf.call(root.childNodes, node);
        if (rootIdx >= 0) checkBoundary(root, rootIdx, pos);
        if (i >= effectiveLen) continue;
        if (node.nodeType === 3) {
          const text = node.textContent ?? '';
          if (range) {
            if (range.startContainer === node) fromPos = pos + Math.min(range.startOffset, text.length);
            if (range.endContainer === node) toPos = pos + Math.min(range.endOffset, text.length);
          }
          if (text) {
            items.push({ type: 'text', text });
            pos += text.length;
          }
        } else if (node.nodeType === 1) {
          const el = node as HTMLElement;
          if (el.hasAttribute('data-shell-label')) {
            const original = labels[Number(el.dataset.shellLabel)];
            if (original) {
              const after = pos + 1;
              if (range) {
                if (el.contains(range.startContainer)) fromPos = after;
                if (el.contains(range.endContainer)) toPos = after;
              }
              items.push(original);
              pos = after;
            }
          } else if (el.tagName === 'BR') {
            items.push({ type: 'hardBreak' });
            pos += 1;
          } else {
            walkInlineContainer(el, items);
          }
        }
      }
    }
    paragraphs.push(items.length ? { type: 'paragraph', content: items } : { type: 'paragraph' });
    pos += 1; // paragraph closing token
  }
  if (range) {
    if (range.startContainer === root && range.startOffset === root.childNodes.length) fromPos = Math.max(1, pos - 1);
    if (range.endContainer === root && range.endOffset === root.childNodes.length) toPos = Math.max(1, pos - 1);
  }
  const maxPos = Math.max(1, pos - 1);
  const clamp = (n: number) => Math.max(1, Math.min(n, maxPos));
  const selection = fromPos !== undefined ? { from: clamp(fromPos), to: clamp(toPos ?? fromPos) } : undefined;
  return { doc: { type: 'doc', content: paragraphs }, selection };
}

function ShellTaskLabel({ id, title, remove }: { id: string; title: string; remove: () => void }) {
  const { t } = useTranslation('ui');
  const card = useTaskCard(id, () => useViewStore.getState().openTask(id, { reader: true }), title);
  const mark = useProjectMarks().get(id);
  if (mark) {
    return (
      <span className="inline" data-label="task" data-label-project="">
        <LabelFace kind="project" contentEditable={false} style={projectFace(mark)}>
          <button type="button" className="inline-flex min-w-0 items-center gap-1" onMouseDown={e => e.preventDefault()}>
            <ProjectLabelText mark={mark} />
          </button>
          <LabelRemove name={t('coordinatorCard.removeTask', { id: mark.id })} remove={remove} />
        </LabelFace>
      </span>
    );
  }
  return (
    <span className="inline" data-label="task">
      <LabelPopover kind="task" name={id}
        face={<TaskLabelText id={id} title={card.task?.title ?? title} mark={card.mark('size-3')} project={card.task?.projectId} />}
        tail={<LabelRemove name={t('coordinatorCard.removeTask', { id })} remove={remove} />}
        header={card.header}
        actions={close => <>{card.openButton(close)}
          <button type="button" className="px-2 py-1 text-muted" onClick={remove}>{t('input.remove')}</button></>}>
        {card.body}
      </LabelPopover>
    </span>
  );
}

function ShellAnswerLabel({ attrs, remove }: { attrs: Extract<Inline, { type: 'answerLabel' }>['attrs']; remove: () => void }) {
  const { t } = useTranslation('ui');
  const held = useWorkspaceSelector(data => taskIndex(data.tasks, data.info.counts.children).byId.get(attrs.task)?.state === 'held');
  return (
    <span className="inline" data-label="answer" data-held={held || undefined}
      data-answer-task={attrs.task} data-answer-question={attrs.question} data-answer-n={attrs.n} data-answer-answer={attrs.answer}>
      <LabelFace kind="answer" contentEditable={false} title={`${attrs.task} ${attrs.answer}`}>
        <AnswerLabelText n={attrs.n} name={attrs.name} />
        <button type="button" aria-label={t('input.skipAnswer')} onMouseDown={e => e.preventDefault()} onClick={remove}
          className="grid size-[18px] place-items-center rounded-full text-muted hover:bg-hover"><Icon name="close" className="size-3" /></button>
      </LabelFace>
    </span>
  );
}

function ShellAutomationLabel({ id, name, remove }: { id: string; name: string; remove: () => void }) {
  const { t } = useTranslation('ui');
  const label = id === 'new' ? t('input.newAutomation') : id;
  return (
    <span className="inline" data-label="automation" data-automation={id}>
      <LabelFace kind="task" contentEditable={false} className={AUTOMATION_FACE} title={id === 'new' ? label : formatTask(id, name)}>
        <AutomationLabelText id={id} name={name} />
        <LabelRemove name={t('coordinatorCard.removeTask', { id: label })} remove={remove} />
      </LabelFace>
    </span>
  );
}

function ShellSkillLabel({ name, catalog }: { name: string; catalog: SkillCatalog }) {
  const { t } = useTranslation('ui');
  const warning = catalog.status === 'loading' ? undefined : { usable: undefined, gone: t('input.skillsChanged'), unknown: skillsUnverified(t, catalog) }[skillStanding(catalog, name)];
  return (
    <span className="inline" data-label="skill">
      <LabelFace kind="skill" contentEditable={false} title={warning} className={cn(warning && 'border-dashed border-warn text-warn')}>
        <UseMark kind="skill" />{name}
      </LabelFace>
    </span>
  );
}

function removeInlineAt(doc: Document, pIndex: number, iIndex: number): Document {
  return {
    type: 'doc',
    content: doc.content.map((p, pi) => {
      if (pi !== pIndex || !p.content) return p;
      const next = p.content.filter((_, ii) => ii !== iIndex);
      return next.length ? { type: 'paragraph', content: next } : { type: 'paragraph' };
    }),
  };
}

export type LazyLabelEditorProps = Omit<LabelEditorProps, 'onReady'> & {
  pendingTriggerRef?: React.MutableRefObject<TriggerChar | null>;
  activateSignal?: number;
};

/**
 * One owner for deferred loading of LabelEditor and the lightweight editable shell shown until the editor mounts.
 * All writes go through the single canonical draft owner (changeInputDraft in draft.ts); no second draft store exists.
 */
export const LazyLabelEditor = memo(function LazyLabelEditor({
  pendingTriggerRef, activateSignal = 0, ...props
}: LazyLabelEditorProps) {
  const { draftKey, catalog, onSend, disabled, tall, placeholder, onLong, editorRef } = props;
  const { t } = useTranslation('ui');
  const at = useSurfaceDocument();
  const open = useConversation(state => state.open);
  const focusRequested = useConversation(state => state.focusRequested);

  const [mod, setMod] = useState<LabelEditorModule | undefined>(() => editorModule.peek());
  const [swapReady, setSwapReady] = useState<boolean>(() => editorModule.peek() !== undefined);

  const surfaceRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLSpanElement>(null);
  const composingRef = useRef(false);
  const dirtyRef = useRef(false);
  const selfWritingRef = useRef(false);
  const lastSyncedDocRef = useRef<string>(currentInputDraftValues(draftKey).doc ?? '');
  const labelsRef = useRef<Inline[]>([]);
  const handoffRef = useRef<ShellHandoff | null>(null);
  const pendingFocusAtRef = useRef<true | FocusAt | null>(null);
  const loadingStartedRef = useRef(editorModule.peek() !== undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const [shellState, setShellState] = useState(() => ({
    docRaw: currentInputDraftValues(draftKey).doc ?? '',
    version: 0,
  }));

  const doc = useMemo(() => draftDocument({ doc: shellState.docRaw }), [shellState.docRaw]);

  // Analyze content/labels identically to draft-placeholder.ts.
  const { hasContentInline, lastHintLabelKey, flatLabels } = useMemo(() => {
    let hasContent = false;
    let lastKey: string | null = null;
    const labels: Inline[] = [];
    doc.content.forEach((p, pi) => {
      p.content?.forEach((node, ii) => {
        if (!hasContent) hasContent = hasInlineContent(node.type, node.type === 'text' ? node.text : undefined);
        if (node.type !== 'text' && node.type !== 'hardBreak') {
          const idx = labels.length;
          labels.push(node);
          if (HINT_LABEL_TYPES.has(node.type)) lastKey = `${pi}:${ii}:${idx}`;
        }
      });
    });
    return { hasContentInline: hasContent, lastHintLabelKey: lastKey, flatLabels: labels };
  }, [doc]);
  labelsRef.current = flatLabels;

  const captureHandoff = useCallback(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const focused = el.ownerDocument.activeElement === el || el.contains(el.ownerDocument.activeElement);
    const { doc: parsed, selection } = readShellState(el, labelsRef.current);
    // Flush only if the user actually edited the shell DOM; never overwrite external canonical updates.
    if (!composingRef.current && dirtyRef.current) {
      dirtyRef.current = false;
      const parsedRaw = JSON.stringify(parsed);
      if (parsedRaw !== lastSyncedDocRef.current) {
        selfWritingRef.current = true;
        try {
          changeInputDraft(draftKey, () => parsed);
          lastSyncedDocRef.current = currentInputDraftValues(draftKey).doc ?? '';
        } finally {
          selfWritingRef.current = false;
        }
      }
    }
    const trigger = pendingTriggerRef?.current ?? undefined;
    if (pendingTriggerRef) pendingTriggerRef.current = null;
    const focusAt = pendingFocusAtRef.current ?? undefined;
    pendingFocusAtRef.current = null;
    if (focused || trigger || focusAt) {
      handoffRef.current = {
        focus: focused || !!focusAt || !!trigger,
        selection: !focusAt ? selection : undefined,
        focusAt,
        trigger,
      };
    }
  }, [draftKey, pendingTriggerRef]);

  const finishSwapIfReady = useCallback((loaded: LabelEditorModule) => {
    if (!mountedRef.current) return;
    setMod(loaded);
    if (!composingRef.current) {
      captureHandoff();
      setSwapReady(true);
    }
  }, [captureHandoff]);

  const activate = useCallback(() => {
    const cached = editorModule.peek();
    if (cached) {
      finishSwapIfReady(cached);
      return;
    }
    if (loadingStartedRef.current) return;
    loadingStartedRef.current = true;
    void editorModule.load().then(
      loaded => finishSwapIfReady(loaded),
      () => { loadingStartedRef.current = false; },
    );
  }, [finishSwapIfReady]);

  // External activation signals (toolbar triggers, voice listen, focusCoordinator).
  useEffect(() => {
    if (activateSignal > 0 && !swapReady) activate();
  }, [activateSignal, swapReady, activate]);

  useEffect(() => {
    if (focusRequested && open && !swapReady) {
      pendingFocusAtRef.current = focusRequested;
      activate();
    }
  }, [focusRequested, open, swapReady, activate]);

  // Idle preload only after the input is shown and writable (workspace/conversation painted), never before first paint.
  useEffect(() => {
    if (!open || disabled || swapReady) return;
    if (editorModule.peek()) {
      finishSwapIfReady(editorModule.peek()!);
      return;
    }
    const view = at.defaultView;
    let cancelIdle: (() => void) | null = null;
    const frame = (view ?? window).requestAnimationFrame(() => {
      cancelIdle = scheduleIdle(view, activate);
    });
    return () => {
      (view ?? window).cancelAnimationFrame(frame);
      cancelIdle?.();
    };
  }, [open, disabled, swapReady, at, activate, finishSwapIfReady]);

  // Sync external canonical draft changes (never redrawing on the shell's own keystrokes).
  useLayoutEffect(() => {
    if (swapReady) return;
    const sync = () => {
      const next = currentInputDraftValues(draftKey).doc ?? '';
      if (next !== lastSyncedDocRef.current) {
        dirtyRef.current = false;
        lastSyncedDocRef.current = next;
        setShellState(prev => ({ docRaw: next, version: prev.version + 1 }));
      }
    };
    sync();
    return useDraftStore.subscribe(state => {
      if (selfWritingRef.current || composingRef.current) return;
      const next = readInputDraftValues(state.entries, draftKey).doc ?? '';
      if (next !== lastSyncedDocRef.current) {
        dirtyRef.current = false;
        lastSyncedDocRef.current = next;
        setShellState(prev => ({ docRaw: next, version: prev.version + 1 }));
      }
    });
  }, [draftKey, swapReady]);

  // Register the shell element with coordinator focus handoff until LabelEditor takes over.
  useLayoutEffect(() => {
    if (swapReady) return;
    observeComposition(at);
    const el = surfaceRef.current;
    if (!el) return;
    return registerCoordinatorField(el, () => {
      const req = useConversation.getState().focusRequested;
      if (req) pendingFocusAtRef.current = req;
      const next = currentInputDraftValues(draftKey).doc ?? '';
      if (next !== lastSyncedDocRef.current) {
        lastSyncedDocRef.current = next;
        setShellState(prev => ({ docRaw: next, version: prev.version + 1 }));
      }
      activate();
    });
  }, [at, draftKey, swapReady, shellState.version, activate]);

  // Position the label-only inline hint identically to AtomSurface (atom-surface.tsx:128-141).
  useLayoutEffect(() => {
    if (swapReady) return;
    const surface = surfaceRef.current, layer = layerRef.current, hint = hintRef.current;
    if (!surface || !layer || !hint) return;
    const place = () => {
      if (hasContentInline || !lastHintLabelKey) {
        hint.hidden = true;
        hint.removeAttribute('data-placeholder');
        return;
      }
      const labelEl = surface.querySelector<HTMLElement>('[data-shell-last-hint-label]');
      if (!labelEl) { hint.hidden = true; return; }
      const style = getComputedStyle(surface);
      layer.style.font = style.font;
      layer.style.letterSpacing = style.letterSpacing;
      const box = labelEl.getBoundingClientRect();
      const root = surface.getBoundingClientRect();
      const origin = layer.getBoundingClientRect();
      const room = Math.max(0, Math.floor(root.right - Number.parseFloat(style.paddingRight) - box.right));
      hint.hidden = room < 4 * Number.parseFloat(style.fontSize);
      if (!hint.hidden) {
        hint.dataset.placeholder = placeholder;
        if (hint.textContent !== placeholder) hint.textContent = placeholder;
        hint.style.left = `${box.right - origin.left}px`;
        hint.style.top = `${box.top - origin.top}px`;
        hint.style.width = `${room}px`;
      } else {
        hint.removeAttribute('data-placeholder');
      }
    };
    place();
    const resize = sizeObserver(surface, place);
    resize.observe(surface);
    return () => resize.disconnect();
  }, [swapReady, hasContentInline, lastHintLabelKey, placeholder, shellState.version]);

  const hideInlineHints = useCallback(() => {
    const surface = surfaceRef.current;
    if (surface) {
      const first = surface.querySelector<HTMLElement>('p[data-placeholder]');
      if (first) first.removeAttribute('data-placeholder');
    }
    if (hintRef.current) {
      hintRef.current.hidden = true;
      hintRef.current.removeAttribute('data-placeholder');
    }
  }, []);

  const flushShellInput = useCallback(() => {
    const el = surfaceRef.current;
    if (!el) return;
    dirtyRef.current = false;
    const { doc: parsed } = readShellState(el, labelsRef.current);
    const hasInline = parsed.content.some(p => p.content?.some(n => hasInlineContent(n.type, n.type === 'text' ? n.text : undefined)));
    if (hasInline) hideInlineHints();
    else {
      const first = el.querySelector<HTMLElement>('p');
      if (first && !lastHintLabelKey) first.setAttribute('data-placeholder', placeholder);
    }
    selfWritingRef.current = true;
    try {
      changeInputDraft(draftKey, () => parsed);
      lastSyncedDocRef.current = currentInputDraftValues(draftKey).doc ?? '';
    } finally {
      selfWritingRef.current = false;
    }
    onLong(el.scrollHeight > 112);
  }, [draftKey, hideInlineHints, lastHintLabelKey, onLong, placeholder]);

  const handleReady = useCallback((editor: Editor) => {
    editorRef.current = editor;
    const handoff = handoffRef.current;
    handoffRef.current = null;
    if (handoff) {
      const maxPos = Math.max(1, editor.state.doc.content.size - 1);
      const clamp = (n: number) => Math.max(1, Math.min(n, maxPos));
      const resolveFocusTarget = (): number | 'end' => {
        if (handoff.selection) return clamp(handoff.selection.to);
        if (handoff.focusAt) return handoff.focusAt === true ? 'end' : afterAtom(editor, handoff.focusAt) ?? 'end';
        return 'end';
      };
      if (handoff.trigger && mod) {
        const target = resolveFocusTarget();
        if (typeof target === 'number') editor.commands.setTextSelection(target);
        else editor.commands.focus(target);
        mod.typeTrigger(editor, handoff.trigger);
      } else if (handoff.focus) {
        if (handoff.selection && handoff.selection.from !== handoff.selection.to) {
          editor.commands.setTextSelection({ from: clamp(handoff.selection.from), to: clamp(handoff.selection.to) });
          editor.view.focus();
        } else {
          const target = resolveFocusTarget();
          if (typeof target === 'number') {
            editor.commands.setTextSelection(target);
            editor.view.focus();
          } else {
            editor.commands.focus(target);
          }
        }
      }
    }
    onLong(editor.view.dom.scrollHeight > 112);
  }, [editorRef, mod, onLong]);

  if (swapReady && mod) {
    const Loaded = mod.LabelEditor;
    return <Loaded {...props} onReady={handleReady} />;
  }

  let labelCursor = 0;
  const paragraphs: ReactNode[] = doc.content.map((p, pi) => {
    const isEmptyPlaceholder = !hasContentInline && !lastHintLabelKey && pi === 0;
    const children: ReactNode[] = [];
    if (p.content?.length) {
      p.content.forEach((node, ii) => {
        if (node.type === 'text') {
          children.push(node.text);
        } else if (node.type === 'hardBreak') {
          children.push(<br key={`br-${ii}`} />);
        } else {
          const idx = labelCursor++;
          const key = `${pi}:${ii}:${idx}`;
          const isLastHint = !hasContentInline && key === lastHintLabelKey;
          const remove = () => {
            changeInputDraft(draftKey, current => removeInlineAt(current, pi, ii));
            activate();
          };
          let face: ReactNode = null;
          if (node.type === 'taskLabel') face = <ShellTaskLabel id={node.attrs.id} title={node.attrs.title} remove={remove} />;
          else if (node.type === 'answerLabel') face = <ShellAnswerLabel attrs={node.attrs} remove={remove} />;
          else if (node.type === 'replyLabel') face = <span className="inline" contentEditable={false}><ReplyLabel reply={{ id: node.attrs.id, answeredAt: node.attrs.answeredAt, head: '' }} remove={remove} /></span>;
          else if (node.type === 'automationLabel') face = <ShellAutomationLabel id={node.attrs.id} name={node.attrs.name} remove={remove} />;
          else if (node.type === 'skillLabel') face = <ShellSkillLabel name={node.attrs.name} catalog={catalog} />;
          children.push(
            <span key={key} contentEditable={false} data-shell-label={idx} data-shell-last-hint-label={isLastHint ? '' : undefined} className="inline">
              {face}
            </span>,
          );
        }
      });
    } else {
      children.push(<br key="empty" />);
    }
    return (
      <p key={pi} data-placeholder={isEmptyPlaceholder ? placeholder : undefined} className={isEmptyPlaceholder ? PLACEHOLDER_CLASS : undefined}>
        {children}
      </p>
    );
  });

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (composingRef.current || isComposingKey(event.nativeEvent)) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      const shortcut = event.metaKey || event.ctrlKey;
      if (!shortcut && enterBreaksLine(at)) { activate(); return; }
      event.preventDefault();
      flushShellInput();
      if (!disabled) onSend();
      return;
    }
    if (event.key.length === 1 || event.key === 'Backspace' || event.key === 'Delete') activate();
  };

  const handlePaste = (_event: ClipboardEvent<HTMLDivElement>) => {
    activate();
  };

  return (
    <div className="relative flex min-h-0 min-w-0 flex-col [&_.ProseMirror_p]:m-0">
      <div data-label-editor className="grid min-h-control-md min-w-0 overflow-y-auto text-base"
        style={{ maxHeight: `min(${tall ? '65dvh' : 'calc(10lh + 16px)'}, var(--coordinator-editor-room, 100dvh))` }}>
        <div
          ref={surfaceRef}
          key={shellState.version}
          contentEditable={!disabled}
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label={t('coordinatorCard.sendTo')}
          title={t(enterBreaksLine(at) ? 'ui:input.touchEnterHint' : 'ui:input.enterHint')}
          data-one-input=""
          data-editor-shell=""
          className={SURFACE_CLASS}
          onPointerEnter={activate}
          onPointerDown={activate}
          onFocus={activate}
          onBeforeInput={() => { dirtyRef.current = true; hideInlineHints(); activate(); }}
          onInput={() => {
            dirtyRef.current = true;
            if (!composingRef.current) flushShellInput();
            else hideInlineHints();
            activate();
          }}
          onCompositionStart={() => {
            composingRef.current = true;
            dirtyRef.current = true;
            hideInlineHints();
            activate();
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
            flushShellInput();
            const loaded = editorModule.peek();
            if (loaded) finishSwapIfReady(loaded);
          }}
          onBlur={() => {
            if (composingRef.current) {
              composingRef.current = false;
              flushShellInput();
            }
            const loaded = editorModule.peek();
            if (loaded && loadingStartedRef.current) finishSwapIfReady(loaded);
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
        >
          {paragraphs}
        </div>
        <div ref={layerRef} data-label-layer className="pointer-events-none col-start-1 row-start-1 grid min-h-0 min-w-0 [contain:size]">
          <span ref={hintRef} hidden className="relative col-start-1 row-start-1 self-start justify-self-start pointer-events-none truncate text-soft" />
        </div>
      </div>
    </div>
  );
});
