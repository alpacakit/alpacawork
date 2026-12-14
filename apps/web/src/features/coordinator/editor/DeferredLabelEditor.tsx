import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Editor } from '@tiptap/react';
import { isComposingKey, observeComposition } from '@/components/ui/composing';
import { PASTE_AS_FILE_CHARACTERS } from '@/domain/attachments';
import { failedAddress } from '@/lib/failed-address';
import { hasCoarsePointer } from '@/lib/input-capabilities';
import { sizeObserver, useSurfaceDocument } from '@/lib/surface';
import { useConversation, type AnswerAt, type FocusAt } from '../coordinator';
import { slideChips } from './answer-chips';
import { draftDocument, hasInlineContent, sameAnswer, type Document, type Inline } from './document';
import { changeInputDraft, currentInputDraftValues, registerCoordinatorField, useInputDraftSelector } from './draft';
import { AnswerLabelView, AutomationLabelView, ReplyLabelView, SkillLabelView, TaskLabelView } from './label-views';
import { readShellDocument } from './shell-document';
import { type SkillCatalog } from './skills';
import type { LabelEditorHandoff, LabelEditorProps, TriggerChar } from './LabelEditor';

type LabelEditorModule = typeof import('./LabelEditor');
type LazyModuleHandle<T> = {
  load: (again?: string) => Promise<T>;
  peek: () => T | undefined;
};

/**
 * Cached dynamic loader matching the shared lazy-surface contract:
 * one in-flight request, cleared on failure so later attempts retry cleanly.
 */
function defineLazyModule<T>(importer: () => Promise<T>): LazyModuleHandle<T> {
  let resolved: T | undefined;
  let pending: Promise<T> | null = null;

  const load = (again?: string): Promise<T> => {
    if (resolved !== undefined) return Promise.resolve(resolved);
    if (!again && pending) return pending;
    const request = (again ? (import(/* @vite-ignore */ again) as Promise<T>) : importer()).then(
      mod => {
        resolved = mod;
        pending = null;
        return mod;
      },
      error => {
        if (pending === request) pending = null;
        throw error;
      },
    );
    pending = request;
    return request;
  };

  return { load, peek: () => resolved };
}

const labelEditorModule = defineLazyModule<LabelEditorModule>(() => import('./LabelEditor'));

/** Delay before idle preloading starts so initial page load and stabilization stay free of editor JS. */
const IDLE_PRELOAD_DELAY_MS = 4500;
const IDLE_PRELOAD_TIMEOUT_MS = 2000;

/** Starts loading the rich editor chunk ahead of activation; safe to call repeatedly. */
export function preloadLabelEditor(): Promise<LabelEditorModule | undefined> {
  return labelEditorModule.load().catch(() => undefined);
}

const enterBreaksLine = (at: globalThis.Document) => (at.defaultView ? hasCoarsePointer(at.defaultView) : false);

function isAtomInline(node: Inline): boolean {
  return node.type !== 'text' && node.type !== 'hardBreak';
}

function matchesFocusAt(node: Inline, at: FocusAt): boolean {
  if ('label' in at) return node.type === 'taskLabel' && node.attrs.id === at.label;
  if ('automation' in at) return node.type === 'automationLabel' && node.attrs.id === at.automation;
  return node.type === 'answerLabel' && sameAnswer(node.attrs as AnswerAt, at);
}

function placeCaretInShell(root: HTMLElement, atoms: readonly Inline[], at: true | FocusAt) {
  const selection = root.ownerDocument.getSelection();
  if (!selection) return;
  const range = root.ownerDocument.createRange();

  if (at !== true) {
    const targetIndex = atoms.findIndex(atom => matchesFocusAt(atom, at));
    if (targetIndex >= 0) {
      const atomEl = root.querySelector<HTMLElement>(`[data-shell-atom="${targetIndex}"]`);
      if (atomEl && atomEl.parentNode) {
        const next = atomEl.nextSibling;
        if (('label' in at || 'automation' in at) && next?.nodeType === 3 && (next.textContent ?? '').startsWith(' ')) {
          range.setStart(next, 1);
          range.collapse(true);
        } else {
          range.setStartAfter(atomEl);
          range.collapse(true);
        }
        selection.removeAllRanges();
        selection.addRange(range);
        return;
      }
    }
  }

  const paragraphs = root.querySelectorAll('p');
  const lastParagraph = paragraphs.length ? paragraphs[paragraphs.length - 1]! : root;
  const children = [...lastParagraph.childNodes];
  const last = children.at(-1);
  if (last && last.nodeType === 1 && (last as HTMLElement).hasAttribute('data-shell-sentinel')) {
    range.setStart(lastParagraph, Math.max(0, children.length - 1));
  } else if (last && last.nodeType === 3) {
    range.setStart(last, (last.textContent ?? '').length);
  } else {
    range.selectNodeContents(lastParagraph);
    range.collapse(false);
  }
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function removeAtomFromDocument(doc: Document, targetAtomIndex: number): Document {
  let seen = 0;
  return {
    type: 'doc',
    content: doc.content.map(paragraph => {
      if (!paragraph.content?.length) return paragraph;
      const kept = paragraph.content.filter(node => {
        if (!isAtomInline(node)) return true;
        const match = seen === targetAtomIndex;
        seen += 1;
        return !match;
      });
      return kept.length ? { type: 'paragraph', content: kept } : { type: 'paragraph' };
    }),
  };
}

const inShellAtom = (target: EventTarget | null) => target instanceof Element && !!target.closest('[data-shell-atom]');

function ShellAtom({
  node,
  atomIndex,
  hintAnchor,
  catalog,
  onRemove,
}: {
  node: Inline;
  atomIndex: number;
  hintAnchor: boolean;
  catalog: SkillCatalog;
  onRemove: (index: number) => void;
}) {
  const remove = () => onRemove(atomIndex);
  let face = null;
  if (node.type === 'taskLabel') face = <TaskLabelView id={node.attrs.id} title={node.attrs.title} remove={remove} />;
  else if (node.type === 'answerLabel') face = <AnswerLabelView {...node.attrs} remove={() => { slideChips(); remove(); }} />;
  else if (node.type === 'replyLabel') face = <ReplyLabelView id={node.attrs.id} answeredAt={node.attrs.answeredAt} remove={remove} />;
  else if (node.type === 'automationLabel') face = <AutomationLabelView id={node.attrs.id} name={node.attrs.name} remove={remove} />;
  else if (node.type === 'skillLabel') face = <SkillLabelView name={node.attrs.name} catalog={catalog} />;
  if (!face) return null;
  return <span data-shell-atom={atomIndex} data-shell-hint-anchor={hintAnchor || undefined} contentEditable={false} className="inline">{face}</span>;
}

const ShellParagraphs = memo(function ShellParagraphs({
  doc,
  placeholder,
  emptyHint,
  hintAtomIndex,
  catalog,
  onRemoveAtom,
}: {
  doc: Document;
  placeholder: string;
  emptyHint: boolean;
  hintAtomIndex: number | null;
  catalog: SkillCatalog;
  onRemoveAtom: (index: number) => void;
}) {
  let atomCursor = 0;
  return <>
    {doc.content.map((paragraph, pIndex) => {
      const items = paragraph.content ?? [];
      const firstEmpty = pIndex === 0 && emptyHint;
      return <p key={pIndex}
        data-placeholder={firstEmpty ? placeholder : undefined}
        className={firstEmpty ? 'relative before:pointer-events-none before:absolute before:inset-x-0 before:truncate before:text-soft before:content-[attr(data-placeholder)]' : undefined}>
        {items.length ? items.map((node, iIndex) => {
          if (node.type === 'text') return node.text;
          if (node.type === 'hardBreak') return <br key={iIndex} />;
          const atomIndex = atomCursor++;
          return <ShellAtom key={iIndex} node={node} atomIndex={atomIndex} hintAnchor={hintAtomIndex === atomIndex} catalog={catalog} onRemove={onRemoveAtom} />;
        }) : <br data-shell-sentinel />}
      </p>;
    })}
  </>;
});

type ShellProps = Omit<LabelEditorProps, 'initialHandoff' | 'onHandoffConsumed'> & {
  onActivate: () => void;
  readyModule: LabelEditorModule | null;
  onCompleteHandoff: (loaded: LabelEditorModule, handoff: LabelEditorHandoff | null) => void;
  pendingTriggerRef: React.RefObject<TriggerChar | null>;
};

function LightweightEditorShell({
  draftKey,
  catalog,
  onSend,
  disabled,
  attaching,
  tall,
  placeholder,
  onLong,
  onActivate,
  readyModule,
  onCompleteHandoff,
  pendingTriggerRef,
}: ShellProps) {
  const { t } = useTranslation('ui');
  const at = useSurfaceDocument();
  const shellRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLSpanElement>(null);
  const editingRef = useRef(false);
  const composingRef = useRef(false);
  const swappedRef = useRef(false);
  const pendingFocusAtRef = useRef<true | FocusAt | null>(null);

  const docRaw = useInputDraftSelector(draftKey, values => values.doc ?? '');
  const lastSyncedDocRef = useRef(docRaw);
  const [committed, setCommitted] = useState(() => ({
    key: draftKey,
    docRaw,
    doc: draftDocument({ doc: docRaw }),
    placeholder,
    rev: 0,
  }));

  useLayoutEffect(() => {
    if (composingRef.current) return;
    const sameDoc = docRaw === lastSyncedDocRef.current && draftKey === committed.key;
    if (editingRef.current && sameDoc) return;
    if (sameDoc && placeholder === committed.placeholder) return;
    editingRef.current = false;
    lastSyncedDocRef.current = docRaw;
    setCommitted(prev => ({
      key: draftKey,
      docRaw,
      doc: draftDocument({ doc: docRaw }),
      placeholder,
      rev: prev.rev + 1,
    }));
  }, [docRaw, placeholder, draftKey, committed.key, committed.placeholder]);

  const { atoms, hasContent: docHasContent, lastLabelAtomIndex } = useMemo(() => {
    const list: Inline[] = [];
    let content = false;
    let lastLabel: number | null = null;
    for (const paragraph of committed.doc.content) {
      for (const node of paragraph.content ?? []) {
        if (!content) {
          content = hasInlineContent(node.type, node.type === 'text' ? node.text : undefined);
        }
        if (isAtomInline(node)) {
          const index = list.length;
          list.push(node);
          if (!content && (node.type === 'taskLabel' || node.type === 'replyLabel' || node.type === 'automationLabel')) {
            lastLabel = index;
          }
        }
      }
    }
    return { atoms: list, hasContent: content, lastLabelAtomIndex: lastLabel };
  }, [committed.doc]);

  const atomsRef = useRef(atoms);
  atomsRef.current = atoms;
  const draftKeyRef = useRef(draftKey);
  draftKeyRef.current = draftKey;
  const onLongRef = useRef(onLong);
  onLongRef.current = onLong;
  const onActivateRef = useRef(onActivate);
  onActivateRef.current = onActivate;
  const onCompleteHandoffRef = useRef(onCompleteHandoff);
  onCompleteHandoffRef.current = onCompleteHandoff;
  const readyModuleRef = useRef(readyModule);
  readyModuleRef.current = readyModule;

  const emptyHint = !docHasContent && lastLabelAtomIndex === null;
  const hasLabelHint = !docHasContent && lastLabelAtomIndex !== null;

  const hideHintsImmediately = () => {
    const root = shellRef.current;
    if (root) {
      for (const p of root.querySelectorAll('p[data-placeholder]')) p.removeAttribute('data-placeholder');
    }
    if (hintRef.current) hintRef.current.hidden = true;
  };

  const syncShellToDraft = useCallback(() => {
    const root = shellRef.current;
    if (!root) return null;
    const snapshot = readShellDocument(root, atomsRef.current, at.getSelection());
    // Update lastSyncedDocRef to the canonical doc written by our own edit so the effect skips self-writes.
    lastSyncedDocRef.current = JSON.stringify(snapshot.doc);
    changeInputDraft(draftKeyRef.current, () => snapshot.doc);
    lastSyncedDocRef.current = currentInputDraftValues(draftKeyRef.current).doc ?? '';
    onLongRef.current(root.scrollHeight > 112);
    return snapshot;
  }, [at]);

  const tryFinishHandoff = useCallback((loaded: LabelEditorModule) => {
    if (swappedRef.current || composingRef.current) return;
    swappedRef.current = true;
    const root = shellRef.current;
    const wasFocused = !!root && (at.activeElement === root || root.contains(at.activeElement));
    let selection: number | undefined;
    if (root) {
      const snapshot = editingRef.current
        ? syncShellToDraft()
        : readShellDocument(root, atomsRef.current, at.getSelection());
      if (wasFocused && snapshot && snapshot.caret !== null) {
        selection = snapshot.caret;
      }
    }
    const focusAt = pendingFocusAtRef.current;
    const trigger = pendingTriggerRef.current;
    const handoff: LabelEditorHandoff | null =
      wasFocused || focusAt || trigger
        ? {
            focus: wasFocused || !!focusAt,
            ...(editingRef.current || !focusAt ? { selection } : {}),
            ...(focusAt ? { focusAt } : {}),
            ...(trigger ? { trigger } : {}),
          }
        : null;
    pendingFocusAtRef.current = null;
    pendingTriggerRef.current = null;
    onCompleteHandoffRef.current(loaded, handoff);
  }, [at, pendingTriggerRef, syncShellToDraft]);

  useLayoutEffect(() => {
    if (readyModule && !composingRef.current) {
      tryFinishHandoff(readyModule);
    }
  }, [readyModule, tryFinishHandoff]);

  useLayoutEffect(() => {
    observeComposition(at);
  }, [at]);

  useLayoutEffect(() => {
    const root = shellRef.current;
    if (!root) return;
    onLongRef.current(root.scrollHeight > 112);
  }, [committed.rev, tall]);

  useLayoutEffect(() => {
    const root = shellRef.current;
    if (!root) return;
    return registerCoordinatorField(
      root,
      () => {},
      focusAt => {
        pendingFocusAtRef.current = focusAt;
        placeCaretInShell(root, atomsRef.current, focusAt);
        onActivateRef.current();
      },
    );
  }, [at]);

  useLayoutEffect(() => {
    const hint = hintRef.current, root = shellRef.current;
    if (!hint || !root) return;
    if (!hasLabelHint || editingRef.current) {
      hint.hidden = true;
      return;
    }
    const anchor = root.querySelector<HTMLElement>('[data-shell-hint-anchor]');
    if (!anchor) {
      hint.hidden = true;
      return;
    }
    const place = () => {
      if (editingRef.current || !root.isConnected || !anchor.isConnected) {
        hint.hidden = true;
        return;
      }
      const faceBox = (anchor.querySelector<HTMLElement>('[data-label-face]')?.parentElement ?? anchor).getBoundingClientRect();
      const rootBox = root.getBoundingClientRect();
      const style = getComputedStyle(root);
      const room = Math.max(0, Math.floor(rootBox.right - Number.parseFloat(style.paddingRight) - faceBox.right));
      hint.hidden = room < 4 * Number.parseFloat(style.fontSize);
      if (!hint.hidden) {
        hint.style.left = `${faceBox.right - rootBox.left}px`;
        hint.style.top = `${faceBox.top - rootBox.top}px`;
        hint.style.width = `${room}px`;
      }
    };
    place();
    const ro = sizeObserver(root, place);
    ro.observe(root);
    return () => ro.disconnect();
  }, [hasLabelHint, committed.rev, placeholder, tall]);

  const handleRemoveAtom = useCallback((atomIndex: number) => {
    if (disabled) return;
    editingRef.current = false;
    changeInputDraft(draftKeyRef.current, current => removeAtomFromDocument(current, atomIndex));
  }, [disabled]);

  const handleCompositionStart = () => {
    composingRef.current = true;
    editingRef.current = true;
    hideHintsImmediately();
    if (!disabled) onActivate();
  };

  const handleCompositionEnd = () => {
    composingRef.current = false;
    editingRef.current = true;
    syncShellToDraft();
    const loaded = readyModuleRef.current ?? labelEditorModule.peek();
    if (loaded) tryFinishHandoff(loaded);
  };

  const handleInput = () => {
    editingRef.current = true;
    hideHintsImmediately();
    if (!disabled) onActivate();
    if (!composingRef.current) syncShellToDraft();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' || composingRef.current || isComposingKey(event.nativeEvent) || event.shiftKey) return;
    const shortcut = event.metaKey || event.ctrlKey;
    if (!shortcut && enterBreaksLine(at)) return;
    event.preventDefault();
    if (!disabled) {
      if (editingRef.current) syncShellToDraft();
      onSend();
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const data = event.clipboardData;
    if (!data) return;
    const plain = data.getData('text/plain');
    // Let CoordinatorInput's frame onPaste handle files and attachment-length pastes without inserting raw text.
    if (data.files.length || (attaching && [...plain].length > PASTE_AS_FILE_CHARACTERS)) {
      event.preventDefault();
      return;
    }
    if (!plain) return;
    event.preventDefault();
    editingRef.current = true;
    hideHintsImmediately();
    onActivate();
    if (typeof at.execCommand === 'function' && at.execCommand('insertText', false, plain)) {
      syncShellToDraft();
      return;
    }
    const selection = at.getSelection();
    if (selection && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0);
      range.deleteContents();
      const node = at.createTextNode(plain);
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    syncShellToDraft();
  };

  return <div className="relative flex min-h-0 min-w-0 flex-col [&_p]:m-0">
    <div data-label-editor className="grid min-h-control-md min-w-0 overflow-y-auto text-base"
      style={{ maxHeight: `min(${tall ? '65dvh' : 'calc(10lh + 16px)'}, var(--coordinator-editor-room, 100dvh))` }}>
      <div className="col-start-1 row-start-1 min-w-0">
        <div
          ref={shellRef}
          contentEditable={!disabled}
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label={t('coordinatorCard.sendTo')}
          title={t(enterBreaksLine(at) ? 'ui:input.touchEnterHint' : 'ui:input.enterHint')}
          data-one-input=""
          data-editor-shell=""
          className="min-h-control-md px-4 pt-3 pb-1 text-base whitespace-break-spaces break-words outline-none narrow:px-5.5 narrow:pt-4 pointer-coarse:px-5.5 pointer-coarse:pt-4"
          onPointerDown={e => { if (!disabled && !inShellAtom(e.target)) void preloadLabelEditor(); }}
          onClick={e => { if (!disabled && !inShellAtom(e.target)) onActivate(); }}
          onFocus={e => { if (!disabled && !inShellAtom(e.target)) onActivate(); }}
          onBlur={() => { pendingFocusAtRef.current = null; }}
          onCompositionStart={handleCompositionStart}
          onCompositionEnd={handleCompositionEnd}
          onInput={handleInput}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
        >
          <ShellParagraphs
            key={committed.rev}
            doc={committed.doc}
            placeholder={committed.placeholder}
            emptyHint={emptyHint}
            hintAtomIndex={lastLabelAtomIndex}
            catalog={catalog}
            onRemoveAtom={handleRemoveAtom}
          />
        </div>
      </div>
      <div data-label-layer className="pointer-events-none col-start-1 row-start-1 grid min-h-0 min-w-0 [contain:size]">
        <span
          ref={hintRef}
          hidden
          data-shell-hint=""
          aria-hidden="true"
          data-placeholder={hasLabelHint ? placeholder : undefined}
          className="relative col-start-1 row-start-1 self-start justify-self-start pointer-events-none truncate text-soft"
        >{hasLabelHint ? placeholder : null}</span>
      </div>
    </div>
  </div>;
}

export type DeferredLabelEditorProps = Omit<LabelEditorProps, 'initialHandoff' | 'onHandoffConsumed'> & {
  activateWhen?: boolean;
  triggerRef?: React.RefObject<((char: TriggerChar) => void) | null>;
};

/**
 * Defers downloading and instantiating the Tiptap/ProseMirror LabelEditor until the user interacts with the input
 * (or idle preload finishes and the input is activated), keeping initial render light while preserving visual parity,
 * focus, IME composition, and first keystrokes through the single canonical draft owner.
 */
export function DeferredLabelEditor({ activateWhen = false, triggerRef, ...props }: DeferredLabelEditorProps) {
  const open = useConversation(state => state.open);
  const focusRequested = useConversation(state => state.focusRequested);
  const [activated, setActivated] = useState(false);
  const [readyModule, setReadyModule] = useState<LabelEditorModule | null>(() => null);
  const [mountedModule, setMountedModule] = useState<LabelEditorModule | null>(() => null);
  const [handoff, setHandoff] = useState<LabelEditorHandoff | null>(null);
  const pendingTriggerRef = useRef<TriggerChar | null>(null);
  const loadingRef = useRef(false);

  const activate = useCallback(() => {
    setActivated(true);
    const cached = labelEditorModule.peek();
    if (cached) {
      setReadyModule(cached);
      return;
    }
    if (loadingRef.current) return;
    loadingRef.current = true;
    labelEditorModule.load().then(
      mod => {
        loadingRef.current = false;
        setReadyModule(mod);
      },
      error => {
        const address = failedAddress(error);
        if (!address) {
          loadingRef.current = false;
          return;
        }
        return labelEditorModule.load(`${address.split('?')[0]}?again=${Date.now()}`).then(
          mod => {
            loadingRef.current = false;
            setReadyModule(mod);
          },
          () => {
            loadingRef.current = false;
          },
        );
      },
    );
  }, []);

  useEffect(() => {
    if (activateWhen || (open && focusRequested)) activate();
  }, [activateWhen, open, focusRequested, activate]);

  // Preload the editor chunk quietly during post-load idle time once the composer is open,
  // so clicking the input later activates synchronously with zero fetch wait.
  useEffect(() => {
    if (!open || mountedModule || activated || labelEditorModule.peek()) return;
    let idleId: number | null = null;
    const timer = window.setTimeout(() => {
      if (labelEditorModule.peek()) return;
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(() => { void preloadLabelEditor(); }, { timeout: IDLE_PRELOAD_TIMEOUT_MS });
      } else {
        void preloadLabelEditor();
      }
    }, IDLE_PRELOAD_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      if (idleId !== null && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleId);
    };
  }, [open, mountedModule, activated]);

  useLayoutEffect(() => {
    if (!triggerRef) return;
    triggerRef.current = (char: TriggerChar) => {
      const editor = props.editorRef.current;
      const loaded = mountedModule ?? labelEditorModule.peek();
      if (editor && loaded) {
        loaded.typeTrigger(editor, char);
        return;
      }
      pendingTriggerRef.current = char;
      activate();
    };
    return () => { triggerRef.current = null; };
  }, [triggerRef, props.editorRef, mountedModule, activate]);

  const handleCompleteHandoff = useCallback((loaded: LabelEditorModule, nextHandoff: LabelEditorHandoff | null) => {
    setHandoff(nextHandoff);
    setMountedModule(loaded);
  }, []);

  const clearHandoff = useCallback(() => setHandoff(null), []);

  if (mountedModule) {
    const EditorComponent = mountedModule.LabelEditor;
    return <EditorComponent {...props} initialHandoff={handoff} onHandoffConsumed={clearHandoff} />;
  }

  return <LightweightEditorShell
    {...props}
    onActivate={activate}
    readyModule={activated ? readyModule : null}
    onCompleteHandoff={handleCompleteHandoff}
    pendingTriggerRef={pendingTriggerRef}
  />;
}
