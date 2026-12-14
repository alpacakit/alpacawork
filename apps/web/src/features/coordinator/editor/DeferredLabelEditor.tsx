import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { isComposingKey, observeComposition } from '@/components/ui/composing';
import { failedAddress } from '@/lib/failed-address';
import { sizeObserver, useSurfaceDocument } from '@/lib/surface';
import { useConversation, type AnswerAt, type FocusAt } from '../coordinator';
import { slideChips, stopChipMotion } from './answer-chips';
import { draftDocument, sameAnswer, type Document, type Inline } from './document';
import { changeInputDraft, currentInputDraftValues, registerCoordinatorField, useInputDraftSelector } from './draft';
import {
  DRAFT_HINT_CLASS,
  EDITOR_FRAME_CLASS,
  EDITOR_INPUT_CLASS,
  EDITOR_SCROLL_CLASS,
  EMPTY_PLACEHOLDER_CLASS,
  LABEL_FACE_CLASS,
  LABEL_LAYER_CLASS,
  describeDraftHint,
  editorMaxHeight,
  inputHintTitleKey,
  isAttachmentPaste,
  isEditorLong,
  layoutAtomLayer,
  resolveEnterAction,
  type AtomLayerEntry,
  type DraftHintPlacement,
} from './editor-surface';
import { AnswerLabelView, AutomationLabelView, ReplyLabelView, SkillLabelView, TaskLabelView } from './label-views';
import {
  extractShellAtoms,
  readShellDocument,
  removeInlineAtPos,
  renderShellDom,
  type ShellAtom,
} from './shell-document';
import { type SkillCatalog } from './skills';
import type { LabelEditorHandoff, LabelEditorProps, TriggerChar } from './LabelEditor';

type LabelEditorModule = typeof import('./LabelEditor');
type LazyModuleHandle<T> = {
  load: (again?: string) => Promise<T>;
  preload: () => Promise<T | undefined>;
  peek: () => T | undefined;
  subscribe: (listener: (mod: T) => void) => () => void;
};

/**
 * Cached dynamic loader matching the shared lazy-surface contract:
 * one in-flight request, cleared on failure so later attempts retry cleanly,
 * with a `preload()` handle ready to move into `lib/lazy-module.ts` once merged.
 */
function defineLazyModule<T>(importer: () => Promise<T>): LazyModuleHandle<T> {
  let resolved: T | undefined;
  let pending: Promise<T> | null = null;
  const listeners = new Set<(mod: T) => void>();

  const load = (again?: string): Promise<T> => {
    if (resolved !== undefined) return Promise.resolve(resolved);
    if (!again && pending) return pending;
    const request = (again ? (import(/* @vite-ignore */ again) as Promise<T>) : importer()).then(
      mod => {
        resolved = mod;
        pending = null;
        for (const listener of listeners) listener(mod);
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

  return {
    load,
    preload: () => load().catch(() => undefined),
    peek: () => resolved,
    subscribe: listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

const labelEditorModule = defineLazyModule<LabelEditorModule>(() => import('./LabelEditor'));

/** Starts loading the rich editor chunk ahead of activation; safe to call repeatedly. */
export function preloadLabelEditor(): Promise<LabelEditorModule | undefined> {
  return labelEditorModule.preload();
}

/**
 * Single owner of scheduling idle preload for the rich editor chunk once the page settles.
 * Mounted once at the coordinator card entry (present on both PC and phone regardless of open state)
 * and gated on write capability so read-only / unloaded states never preload.
 */
export function usePreloadLabelEditor(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || labelEditorModule.peek()) return;
    let cancelled = false;
    let rafId: number | null = null;
    let idleId: number | null = null;
    let fallbackTimer: number | null = null;

    const scheduleIdle = () => {
      if (cancelled || labelEditorModule.peek()) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (cancelled || labelEditorModule.peek()) return;
        if (typeof window.requestIdleCallback === 'function') {
          idleId = window.requestIdleCallback(() => {
            idleId = null;
            if (!cancelled) void labelEditorModule.preload();
          });
        } else {
          fallbackTimer = window.setTimeout(() => {
            fallbackTimer = null;
            if (!cancelled) void labelEditorModule.preload();
          }, 0);
        }
      });
    };

    const onLoad = () => scheduleIdle();
    if (document.readyState === 'complete') {
      scheduleIdle();
    } else {
      window.addEventListener('load', onLoad, { once: true });
    }

    return () => {
      cancelled = true;
      window.removeEventListener('load', onLoad);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (idleId !== null && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleId);
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
    };
  }, [enabled]);
}

function matchesFocusAt(node: Inline, at: FocusAt): boolean {
  if ('label' in at) return node.type === 'taskLabel' && node.attrs.id === at.label;
  if ('automation' in at) return node.type === 'automationLabel' && node.attrs.id === at.automation;
  return node.type === 'answerLabel' && sameAnswer(node.attrs as AnswerAt, at);
}

function placeCaretInShell(
  root: HTMLElement,
  atoms: readonly ShellAtom[],
  slotMap: ReadonlyMap<number, HTMLImageElement>,
  at: true | FocusAt,
) {
  const selection = root.ownerDocument.getSelection();
  if (!selection) return;
  const range = root.ownerDocument.createRange();

  if (at !== true) {
    const target = atoms.find(atom => matchesFocusAt(atom.node, at));
    const slotEl = target ? slotMap.get(target.id) : undefined;
    if (slotEl && slotEl.isConnected && slotEl.parentNode) {
      const next = slotEl.nextSibling;
      if (('label' in at || 'automation' in at) && next?.nodeType === 3 && (next.textContent ?? '').startsWith(' ')) {
        range.setStart(next, 1);
        range.collapse(true);
      } else {
        range.setStartAfter(slotEl);
        range.collapse(true);
      }
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
  }

  const paragraphs = root.querySelectorAll('p');
  const lastParagraph = paragraphs.length ? paragraphs[paragraphs.length - 1]! : root;
  const children = [...lastParagraph.childNodes];
  const last = children.at(-1);
  if (last && last.nodeType === 1 && (last as HTMLElement).hasAttribute('data-shell-trailing')) {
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

function sameAtoms(a: readonly ShellAtom[], b: readonly ShellAtom[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.id !== b[i]!.id || a[i]!.pos !== b[i]!.pos) return false;
  }
  return true;
}

function sameHint(a: DraftHintPlacement, b: DraftHintPlacement): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind !== 'afterLabel' || (b.kind === 'afterLabel' && a.pos === b.pos);
}

function ShellAtomFace({
  atom,
  catalog,
  onRemove,
  faceRef,
}: {
  atom: ShellAtom;
  catalog: SkillCatalog;
  onRemove: (atomId: number) => void;
  faceRef: (el: HTMLSpanElement | null) => void;
}) {
  const remove = () => onRemove(atom.id);
  const { node } = atom;
  let face = null;
  if (node.type === 'taskLabel') face = <TaskLabelView id={node.attrs.id} title={node.attrs.title} remove={remove} />;
  else if (node.type === 'answerLabel') face = <AnswerLabelView {...node.attrs} remove={() => { slideChips(); remove(); }} />;
  else if (node.type === 'replyLabel') face = <ReplyLabelView id={node.attrs.id} answeredAt={node.attrs.answeredAt} remove={remove} />;
  else if (node.type === 'automationLabel') face = <AutomationLabelView id={node.attrs.id} name={node.attrs.name} remove={remove} />;
  else if (node.type === 'skillLabel') face = <SkillLabelView name={node.attrs.name} catalog={catalog} />;
  if (!face) return null;
  return <span ref={faceRef} data-label-face="" className={LABEL_FACE_CLASS} style={{ whiteSpace: 'normal' }}>
    {face}
    <span data-label-baseline="" aria-hidden="true" style={{ display: 'inline-block', width: 0, height: 0 }} />
  </span>;
}

type ShellProps = Omit<LabelEditorProps, 'initialHandoff' | 'onHandoffConsumed'> & {
  onActivate: () => void;
  readyModule: LabelEditorModule | null;
  onCompleteHandoff: (loaded: LabelEditorModule, handoff: LabelEditorHandoff | null) => void;
  pendingTriggerRef: React.RefObject<TriggerChar | null>;
};

type ShellView = {
  key: string;
  docRaw: string;
  doc: Document;
  atoms: ShellAtom[];
  hint: DraftHintPlacement;
  placeholder: string;
  domRev: number;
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
  const layerRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLSpanElement>(null);
  const editingRef = useRef(false);
  const composingRef = useRef(false);
  const swappedRef = useRef(false);
  const pendingFocusAtRef = useRef<true | FocusAt | null>(null);
  const nextAtomIdRef = useRef(1);
  const allocAtomId = useCallback(() => nextAtomIdRef.current++, []);

  const docRaw = useInputDraftSelector(draftKey, values => values.doc ?? '');
  const lastSyncedDocRef = useRef(docRaw);
  const syncedKeyRef = useRef(draftKey);
  const slotMapRef = useRef(new Map<number, HTMLImageElement>());
  const faceMapRef = useRef(new Map<number, HTMLElement>());

  const buildView = useCallback((key: string, raw: string, nextPlaceholder: string, domRev: number): ShellView => {
    const doc = draftDocument({ doc: raw });
    const atoms = extractShellAtoms(doc, allocAtomId);
    const hint = describeDraftHint(doc);
    return { key, docRaw: raw, doc, atoms, hint, placeholder: nextPlaceholder, domRev };
  }, [allocAtomId]);

  const [view, setView] = useState<ShellView>(() => buildView(draftKey, docRaw, placeholder, 0));

  const viewRef = useRef(view);
  viewRef.current = view;
  const draftKeyRef = useRef(draftKey);
  draftKeyRef.current = draftKey;
  const placeholderRef = useRef(placeholder);
  placeholderRef.current = placeholder;
  const onLongRef = useRef(onLong);
  onLongRef.current = onLong;
  const onActivateRef = useRef(onActivate);
  onActivateRef.current = onActivate;
  const onCompleteHandoffRef = useRef(onCompleteHandoff);
  onCompleteHandoffRef.current = onCompleteHandoff;
  const readyModuleRef = useRef(readyModule);
  readyModuleRef.current = readyModule;

  const measureLayer = useCallback(() => {
    const root = shellRef.current;
    const layer = layerRef.current;
    if (!root || !layer || !root.isConnected || !layer.isConnected) return;
    const current = viewRef.current;
    const entries: AtomLayerEntry[] = [];
    for (const atom of current.atoms) {
      const slot = slotMapRef.current.get(atom.id);
      const face = faceMapRef.current.get(atom.id);
      if (slot && slot.isConnected && face && face.isConnected) {
        entries.push({ slot, face });
      }
    }
    const hintSlot = composingRef.current ? null : root.querySelector<HTMLElement>('[data-draft-hint]');
    layoutAtomLayer({
      editableRoot: root,
      layer,
      entries,
      hint: hintRef.current,
      hintSlot,
      hintText: current.hint.kind === 'afterLabel' ? current.placeholder : null,
    });
  }, []);

  const replaceFromStore = useCallback((key: string, raw: string, nextPlaceholder: string) => {
    editingRef.current = false;
    lastSyncedDocRef.current = raw;
    syncedKeyRef.current = key;
    const nextDomRev = viewRef.current.domRev + 1;
    const next = buildView(key, raw, nextPlaceholder, nextDomRev);
    viewRef.current = next;
    const root = shellRef.current;
    if (root) {
      renderShellDom(root, next.doc, {
        placeholder: next.placeholder,
        hint: next.hint,
        atoms: next.atoms,
        slotMap: slotMapRef.current,
      });
      onLongRef.current(isEditorLong(root));
    }
    setView(next);
    return next;
  }, [buildView]);

  // Synchronize external canonical draft updates into the imperative editable DOM and React label layer.
  useLayoutEffect(() => {
    if (composingRef.current) return;
    const sameDoc = docRaw === lastSyncedDocRef.current && draftKey === syncedKeyRef.current;
    if (editingRef.current && sameDoc) {
      if (placeholder !== viewRef.current.placeholder) {
        setView(prev => ({ ...prev, placeholder }));
      }
      return;
    }
    if (sameDoc && placeholder === viewRef.current.placeholder) return;
    replaceFromStore(draftKey, docRaw, placeholder);
  }, [docRaw, placeholder, draftKey, replaceFromStore]);

  // Initial imperative DOM render of the editable surface before first paint (React never owns children of `shellRef`).
  const renderedDomRevRef = useRef(-1);
  useLayoutEffect(() => {
    const root = shellRef.current;
    if (!root) return;
    if (renderedDomRevRef.current !== view.domRev) {
      renderedDomRevRef.current = view.domRev;
      // `replaceFromStore` already rendered into `root` for rev > 0; rev 0 renders on initial mount.
      if (view.domRev === 0) {
        renderShellDom(root, view.doc, {
          placeholder: view.placeholder,
          hint: view.hint,
          atoms: view.atoms,
          slotMap: slotMapRef.current,
        });
      }
      onLongRef.current(isEditorLong(root));
    }
    measureLayer();
  }, [view.domRev, view.doc, view.placeholder, view.hint, view.atoms, measureLayer]);

  // Keep slot widths, face coordinates, and inline hint aligned on resize, font load, or label content updates.
  useLayoutEffect(() => {
    const root = shellRef.current;
    const layer = layerRef.current;
    if (!root || !layer) return;
    const hostWindow = layer.ownerDocument.defaultView;
    let pending: number | null = null;
    const schedule = () => {
      if (pending !== null || !hostWindow) return;
      pending = hostWindow.requestAnimationFrame(() => {
        pending = null;
        measureLayer();
      });
    };
    measureLayer();
    const ro = sizeObserver(layer, schedule);
    ro.observe(root);
    for (const face of faceMapRef.current.values()) ro.observe(face);
    const mo = new MutationObserver(schedule);
    mo.observe(layer, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    hostWindow?.addEventListener('resize', schedule);
    return () => {
      if (pending !== null) hostWindow?.cancelAnimationFrame(pending);
      ro.disconnect();
      mo.disconnect();
      hostWindow?.removeEventListener('resize', schedule);
    };
  }, [view.atoms, view.domRev, view.hint, view.placeholder, tall, measureLayer]);

  useLayoutEffect(() => {
    const root = shellRef.current;
    if (!root) return;
    onLongRef.current(isEditorLong(root));
  }, [view.domRev, tall]);

  useLayoutEffect(() => {
    const editorRoot = shellRef.current?.closest('[data-label-editor]');
    return () => { if (editorRoot) stopChipMotion(editorRoot); };
  }, []);

  const hideHintsImmediately = () => {
    const root = shellRef.current;
    if (root) {
      for (const p of root.querySelectorAll('p[data-placeholder]')) {
        p.removeAttribute('data-placeholder');
        p.className = '';
      }
      for (const slot of root.querySelectorAll('[data-draft-hint]')) {
        slot.removeAttribute('data-draft-hint');
      }
    }
    if (hintRef.current) {
      hintRef.current.hidden = true;
      hintRef.current.removeAttribute('data-placeholder');
    }
  };

  const applyHintMarkersInDom = (root: HTMLElement, hint: DraftHintPlacement, atoms: readonly ShellAtom[], text: string) => {
    const firstP = root.querySelector('p');
    for (const p of root.querySelectorAll('p[data-placeholder]')) {
      p.removeAttribute('data-placeholder');
      p.className = '';
    }
    for (const slot of root.querySelectorAll('[data-draft-hint]')) {
      slot.removeAttribute('data-draft-hint');
    }
    if (hint.kind === 'empty' && firstP) {
      firstP.dataset.placeholder = text;
      firstP.className = EMPTY_PLACEHOLDER_CLASS;
    } else if (hint.kind === 'afterLabel') {
      const target = atoms.find(atom => atom.pos === hint.pos);
      const slot = target ? slotMapRef.current.get(target.id) : undefined;
      if (slot && slot.isConnected) slot.dataset.draftHint = text;
    }
  };

  const syncShellToDraft = useCallback(() => {
    const root = shellRef.current;
    if (!root) return null;
    const snapshot = readShellDocument(root, at.getSelection());
    // A1: Never overwrite the canonical draft when the DOM cannot parse cleanly (e.g. duplicate reply labels).
    if (!snapshot.doc) {
      const preserved = currentInputDraftValues(draftKeyRef.current).doc ?? '';
      replaceFromStore(draftKeyRef.current, preserved, placeholderRef.current);
      return null;
    }
    const candidateJson = JSON.stringify(snapshot.doc);
    lastSyncedDocRef.current = candidateJson;
    changeInputDraft(draftKeyRef.current, () => snapshot.doc!);
    const writtenDoc = currentInputDraftValues(draftKeyRef.current).doc ?? '';
    if (writtenDoc !== candidateJson) {
      replaceFromStore(draftKeyRef.current, writtenDoc, placeholderRef.current);
      return null;
    }
    lastSyncedDocRef.current = writtenDoc;
    const nextHint = describeDraftHint(snapshot.doc);
    slotMapRef.current = snapshot.slots;
    applyHintMarkersInDom(root, nextHint, snapshot.survivingAtoms, placeholderRef.current);
    const prev = viewRef.current;
    if (!sameAtoms(prev.atoms, snapshot.survivingAtoms) || !sameHint(prev.hint, nextHint)) {
      const updated: ShellView = {
        ...prev,
        docRaw: writtenDoc,
        doc: snapshot.doc,
        atoms: snapshot.survivingAtoms,
        hint: nextHint,
      };
      viewRef.current = updated;
      setView(updated);
    } else {
      measureLayer();
    }
    onLongRef.current(isEditorLong(root));
    return snapshot;
  }, [at, measureLayer, replaceFromStore]);

  const tryFinishHandoff = useCallback((loaded: LabelEditorModule) => {
    if (swappedRef.current || composingRef.current) return;
    swappedRef.current = true;
    const root = shellRef.current;
    const wasFocused = !!root && (at.activeElement === root || root.contains(at.activeElement));
    let selection: number | undefined;
    if (root) {
      const snapshot = editingRef.current
        ? syncShellToDraft()
        : readShellDocument(root, at.getSelection());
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

  // Register the shell with coordinator focus so external actions (e.g. "Add task to input") commit latest store state
  // into the shell DOM before placing the caret, matching LabelEditor's commitDraft registration.
  useLayoutEffect(() => {
    const root = shellRef.current;
    if (!root) return;
    const commitIfNeeded = () => {
      if (composingRef.current) return;
      const latestRaw = currentInputDraftValues(draftKeyRef.current).doc ?? '';
      if (latestRaw !== lastSyncedDocRef.current || draftKeyRef.current !== syncedKeyRef.current) {
        replaceFromStore(draftKeyRef.current, latestRaw, placeholderRef.current);
      }
    };
    return registerCoordinatorField(
      root,
      commitIfNeeded,
      focusAt => {
        commitIfNeeded();
        pendingFocusAtRef.current = focusAt;
        placeCaretInShell(root, viewRef.current.atoms, slotMapRef.current, focusAt);
        onActivateRef.current();
      },
    );
  }, [at, replaceFromStore]);

  // A3: Remove a label by its exact canonical document position rather than DOM order.
  const handleRemoveAtom = useCallback((atomId: number) => {
    if (disabled) return;
    let targetPos: number | undefined;
    if (editingRef.current && shellRef.current) {
      const snapshot = syncShellToDraft();
      targetPos = snapshot?.survivingAtoms.find(atom => atom.id === atomId)?.pos;
    } else {
      targetPos = viewRef.current.atoms.find(atom => atom.id === atomId)?.pos;
    }
    if (targetPos === undefined) return;
    editingRef.current = false;
    changeInputDraft(draftKeyRef.current, current => removeInlineAtPos(current, targetPos));
  }, [disabled, syncShellToDraft]);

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
    const isComposing = composingRef.current || isComposingKey(event.nativeEvent);
    if (resolveEnterAction(event, isComposing, at) !== 'send') return;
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
    // Let CoordinatorInput's frame onPaste handle files and attachment-length pastes without inserting raw text.
    if (isAttachmentPaste(data, attaching)) {
      event.preventDefault();
      return;
    }
    const plain = data.getData('text/plain');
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

  return <div className={EDITOR_FRAME_CLASS}>
    <div data-label-editor className={EDITOR_SCROLL_CLASS} style={{ maxHeight: editorMaxHeight(tall) }}>
      <div className="col-start-1 row-start-1 min-w-0">
        <div
          ref={shellRef}
          contentEditable={!disabled}
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label={t('coordinatorCard.sendTo')}
          title={t(inputHintTitleKey(at))}
          data-one-input=""
          data-editor-shell=""
          className={`${EDITOR_INPUT_CLASS} whitespace-break-spaces break-words`}
          onClick={() => { if (!disabled) onActivate(); }}
          onFocus={() => { if (!disabled) onActivate(); }}
          onBlur={() => { pendingFocusAtRef.current = null; }}
          onCompositionStart={handleCompositionStart}
          onCompositionEnd={handleCompositionEnd}
          onInput={handleInput}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
        />
      </div>
      <div ref={layerRef} data-label-layer className={LABEL_LAYER_CLASS}>
        {view.atoms.map(atom => (
          <ShellAtomFace
            key={atom.id}
            atom={atom}
            catalog={catalog}
            onRemove={handleRemoveAtom}
            faceRef={el => {
              if (el) faceMapRef.current.set(atom.id, el);
              else faceMapRef.current.delete(atom.id);
            }}
          />
        ))}
        <span ref={hintRef} hidden aria-hidden="true" className={DRAFT_HINT_CLASS} />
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
 * (or post-load idle preload completes and the input is activated), keeping initial render light while preserving
 * visual parity, focus, IME composition, and first keystrokes through the single canonical draft owner.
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
  const deferredHandoffRef = useRef<{ raf: number | null; timer: number | null }>({ raf: null, timer: null });

  const cancelDeferredHandoff = useCallback(() => {
    const pending = deferredHandoffRef.current;
    if (pending.raf !== null) {
      window.cancelAnimationFrame(pending.raf);
      pending.raf = null;
    }
    if (pending.timer !== null) {
      window.clearTimeout(pending.timer);
      pending.timer = null;
    }
  }, []);

  useEffect(() => cancelDeferredHandoff, [cancelDeferredHandoff]);

  const activate = useCallback((immediate = false) => {
    setActivated(true);
    const cached = labelEditorModule.peek();
    if (cached) {
      if (immediate) {
        cancelDeferredHandoff();
        setReadyModule(cached);
        return;
      }
      // Yield past the opening tap/focus paint so the lightweight shell delivers immediate focus,
      // then hand off to the preloaded Tiptap editor in the next task instead of blocking the tap frame.
      if (deferredHandoffRef.current.raf === null && deferredHandoffRef.current.timer === null) {
        deferredHandoffRef.current.raf = window.requestAnimationFrame(() => {
          deferredHandoffRef.current.raf = null;
          deferredHandoffRef.current.timer = window.setTimeout(() => {
            deferredHandoffRef.current.timer = null;
            setReadyModule(cached);
          }, 0);
        });
      }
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
  }, [cancelDeferredHandoff]);

  useEffect(() => {
    if (activateWhen) activate(true);
    else if (open && !props.disabled && focusRequested) activate(false);
  }, [activateWhen, open, props.disabled, focusRequested, activate]);

  // Once the lazy editor chunk finishes preloading, promote the shell on a subsequent idle slice so
  // opening the input later (e.g. tapping the phone capsule) does not pay Tiptap setup cost on tap.
  useEffect(() => {
    if (props.disabled || mountedModule || activated) return;
    let cancelled = false;
    let idleId: number | null = null;
    let fallbackTimer: number | null = null;

    const schedulePromotion = (mod: LabelEditorModule) => {
      if (cancelled || idleId !== null || fallbackTimer !== null) return;
      const promote = () => {
        idleId = null;
        fallbackTimer = null;
        if (cancelled) return;
        setActivated(true);
        setReadyModule(mod);
      };
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(promote);
      } else {
        fallbackTimer = window.setTimeout(promote, 0);
      }
    };

    const cached = labelEditorModule.peek();
    const unsubscribe = cached ? undefined : labelEditorModule.subscribe(schedulePromotion);
    if (cached) schedulePromotion(cached);

    return () => {
      cancelled = true;
      unsubscribe?.();
      if (idleId !== null && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleId);
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
    };
  }, [props.disabled, mountedModule, activated]);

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
      activate(true);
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
