import { useSendGrace } from '@/data/send-grace';
import { useQueryClient } from '@tanstack/react-query';
import { serverTasksFor, useReaderUserQuestion, readerPeopleFor } from '@/data/queries';
import { subscribeReads } from '@/data/read-model';
import { coordinatorWriteBasis } from '@/data/coordinator';
import { canSendWrites } from '@/data/connection';
import { readerTurn, sameTurn } from '@/features/reader/submission';
import { onScreen, swipesOnSend, useSitting, useReaderTurnUnadmitted, type ReaderAdmission, type ReaderCard } from '@/features/reader/next-question';
import { expectWorkAfterSend } from '@/features/reader/work-after-send';
import { memo, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { onceShownOrMovedOn } from '@/lib/later';
import type { Editor } from '@tiptap/react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@/components/ui/icon';
import { Button } from '@/components/ui/button';
import { useWorkspaceSelector } from '@/data/workspace-store';
import { notify } from '@/lib/notify';
import { countUse } from '@/features/telemetry/count';
import { acknowledgeReaderSend, captureReaderSubmission, cancelLocalReaderSend, readerSendReadiness, retryReaderIntent, useReaderSend, type MissingAnswer, type SendScope, type SentIntent } from './reader-send';
import { userTurn } from '@alpacawork/contract';
import { crewOf } from '@/domain/people';
import { decideOf } from '@/domain/questions';
import { useWriteDisabled, useWorkspaceWritable } from '@/data/queries';
import { useDraftStore } from '@/features/forms/draft-store';
import { CoordinatorStatus } from './CoordinatorStatus';
import { CoordinatorPrimaryAction } from './CoordinatorPrimaryAction';
import { useCoordinatorAction, type CoordinatorLaunch } from './coordinator-launch';
import { attachmentsOf } from '@/domain/attachments';
import { useComposerFiles } from '@/features/reader/Attachments';
import { useConversation } from './coordinator';
import { useShared, acknowledgeShared } from './shared';
import { composing, edited } from './editor/lifecycle';
import { currentInputDraftDocument, currentInputDraftValues, focusCoordinator, lockInputVoice, mutateInput, useDraftUnavailable, useInputDraftLocked, useInputDraftSelector, useOpenInputDraft } from './editor/draft';
import { writtenIn } from './editor/document';
import { inlines, answeredQuestions, replyIn, sentBadge, hasContent, serialize, draftDocument, textDocument, type Document } from './editor/document';
import { DeferredLabelEditor } from './editor/DeferredLabelEditor';
import { inputHintTitleKey } from './editor/editor-surface';
import { SLOW_TIP } from '@/features/inbox/ui/tooltip';
import type { TriggerChar } from './editor/LabelEditor';
import { useNewSnippets } from '@/data/snippets';
import { skillMark, useCoordinatorSkills } from './editor/skills';
import { deliverOutgoing, SEND_ERROR, sendError } from './deliver';
import { availableInput, pendingInput, inputDraftFiles, freeze, offerOutgoingUndo, flushLeavingOutbox, holdsReaderTurn, nextDelivery, outgoingKey, useOutbox, type Fixed } from './editor/outbox';
import { useShownConversation } from './shown';
import { /* VoiceInput, */ useVoiceInput } from '@/features/reader/VoiceInput';
import { cn } from '@/lib/utils';
import { COLUMN } from '@/features/reader/reading-column';
import { SurfaceDocument } from '@/lib/surface';
import { useViewStore } from '@/state/view-store';
import { FieldError } from '@/components/ui/field';
import { inputFinger, /* inputSpeak, */ inputTool } from './task-action-slot';
import { useInputPlaceholder } from './editor/placeholder';
import { editableIntent } from './editor/editable-intent';
import { goesDownByItself } from './foot';
import { useSteadyControl } from '@/lib/steady-control';


/** Shared box frame for the open coordinator composer and its loading skeleton: the conversation's input is the one
 * input with the box corner, and its edge says it has the focus. No shadow: it is part of the list's pane, and only the
 * open conversation floats over the list. */
export const COMPOSER_FRAME_CLASS = 'relative flex min-h-0 flex-col rounded-box border border-lit-line surface-raised focus-within:border-muted';
/** Shared tool row geometry for the open coordinator composer and its loading skeleton. */
export const COMPOSER_TOOLS_ROW = 'flex min-h-10 flex-none flex-wrap items-center gap-1 px-2 pb-2 narrow:min-h-13 narrow:gap-0 narrow:px-2 narrow:pb-2 pointer-coarse:min-h-13 pointer-coarse:gap-0 pointer-coarse:px-2 pointer-coarse:pb-2';
/** While the expand button stands in the frame's top corner (inside its rounding, its centre over the round action's),
 * the words and the attachment cards (whose remove marks stand out past their corner) end short of it rather than
 * running under it. */
const EXPAND_ROOM = '[&[data-input-long]_[data-one-input]]:pr-11 narrow:[&[data-input-long]_[data-one-input]]:pr-12 pointer-coarse:[&[data-input-long]_[data-one-input]]:pr-12'
  // The cards keep their width and scroll sideways, so their strip itself ends before the button: room inside it would only be scrolled to.
  + ' [&[data-input-long]_[data-attachments]]:mr-10 narrow:[&[data-input-long]_[data-attachments]]:mr-12 pointer-coarse:[&[data-input-long]_[data-attachments]]:mr-12';

/** Pressed to be sent, what was written is not seen for the frame before it goes (pressSend). */
const SENDING = 'data-sending:[&_[data-one-input]>*]:invisible data-sending:[&_[data-attachments]]:invisible';
/** The words scroll inside their own box, so the room the box keeps over its first line is scrolled away with it and the
 * words would run up to the cards' foot. Most of the room between the cards and the words is the strip's own (12px),
 * which nothing scrolls; the box keeps the rest, so an unscrolled first line stands where it stands without cards. */
const CARDS_ROOM = '[&>[data-attachments]]:pb-3 [&>[data-attachments]~*_[data-one-input]]:pt-0 narrow:[&>[data-attachments]~*_[data-one-input]]:pt-1 pointer-coarse:[&>[data-attachments]~*_[data-one-input]]:pt-1';

/**
 * `launch.next`: the AI the next message goes to (the conversation's `nextLaunch`); null when none can run, and nothing
 * goes. `launch.ready`: the screen has read its workspace and conversation, so `next` is the server's word.
 */
const NO_SHARE = { shareReceipt: '', completedUploads: '' } as const;
const NO_READINESS = { ready: false, missingKey: '' } as const;

export const CoordinatorInput = memo(function CoordinatorInput({ launch }: { launch: CoordinatorLaunch }) {
  const { t } = useTranslation('ui');
  const conversation = useConversation(state => state.conversation);
  const open = useConversation(state => state.open);
  const draftKey = useOpenInputDraft();
  const draftLocked = useInputDraftLocked(draftKey);
  const storageUnavailable = useDraftUnavailable();
  const client = useQueryClient();
  // Selected, not read once: the input is memoized and must be drawn again for another workspace.
  const root = useWorkspaceSelector(data => data.info.root);
  const draftFacts = useInputDraftSelector(draftKey, (values, doc) => {
    const current = doc();
    const answered = answeredQuestions(current).answers;
    return {
      requestId: values.requestId ?? '',
      hasWords: hasContent(current),
      answeredKey: answered ? answered.map(item => `${item.task}\0${item.question}`).join('\n') : '',
    };
  });
  // What each request sent from here may retire in the reader, captured at its press; a recovered one has none.
  // Serve out of reach (or the workspace not taking writes): what goes to it waits, sending above all (canSend). Writing
  // does not wait for serve: what is written is the device's own (draft-store). Only a workspace that takes no writes at
  // all (read-only, or not read yet) has nothing to write toward.
  const unreachable = useWriteDisabled();
  // Re-evaluated when `draftFacts.answeredKey` changes and triggers a re-render of CoordinatorInput.
  const draftUnavailable = useWriteDisabled(() =>
    coordinatorWriteBasis(answeredQuestions(currentInputDraftDocument(draftKey))));
  const writing = useWorkspaceWritable() && !!conversation;
  // An earlier request not yet settled holds the next one (outbox.ts); writing goes on meanwhile.
  useSendGrace(state => state.revision);
  const next = useDraftStore(state => conversation ? nextDelivery(state.entries, root, conversation.id)?.requestId ?? null : null);
  const pending = useDraftStore(state => pendingInput(state.entries, root, draftKey));
  // Opening a task without a user turn cannot settle or miss a reader answer; keep CoordinatorInput out of those card changes.
  const cardTask = useSyncExternalStore(
    useCallback(changed => {
      const offSitting = useSitting.subscribe(changed);
      const offReads = subscribeReads(client, changed);
      return () => { offSitting(); offReads(); };
    }, [client]),
    () => {
      const id = useSitting.getState().card?.taskId;
      if (!id) return undefined;
      const task = serverTasksFor(client)?.find(each => each.id === id);
      return task && userTurn(task.ball) ? task : undefined;
    },
  );
  const activeCardId = cardTask?.id ?? null;
  const heldReader = useReaderTurnUnadmitted(cardTask?.id) && !!conversation;
  const shownConversation = useShownConversation();
  const [long, setLongState] = useState(false), [tall, setTall] = useState(false);
  const longRef = useRef(false);
  const setLong = useCallback((next: boolean) => {
    if (next === longRef.current) return;
    longRef.current = next;
    setLongState(next);
  }, []);
  const editor = useRef<Editor | null>(null);
  const trigger = useRef<((char: TriggerChar) => void) | null>(null);
  const lockVoice = useCallback((active: boolean) => lockInputVoice(draftKey, active), [draftKey]);
  const voice = useVoiceInput(editor, !open || unreachable || !conversation, lockVoice);
  const recording = voice.active;
  // The one line's microphone brings this input up and records into it at once,
  // as its own microphone does: the words go after what is there (the task's label it starts with), as typing would.
  const listen = useConversation(state => state.listen);
  // The conversation is shown: opened, or in its own window (which shows nothing else). Shown, the input stays up.
  const expanded = useConversation(state => state.expanded);
  const providedDocument = useContext(SurfaceDocument);
  const surface = providedDocument ?? document;
  const own = providedDocument !== null, shown = own || expanded;
  useEffect(() => {
    if (!listen || !voice.enabled) return;
    let timer = 0, tries = 0;
    const go = () => {
      if (editor.current && conversation && !unreachable) {
        useConversation.setState({ listen: false });
        editor.current.commands.setTextSelection(editor.current.state.doc.content.size - 1); voice.toggle();
      } else if (tries++ < 60) timer = window.setTimeout(go, 50);
      else useConversation.setState({ listen: false });
    };
    go();
    return () => clearTimeout(timer);
  }, [listen, voice.enabled, conversation, unreachable]);

  const files = useComposerFiles(draftKey, { kind: 'coordinator', conversationId: conversation?.id ?? '' }, !writing, inputDraftFiles(root, draftFacts.requestId));
  // The agent the next message goes to: its skills are the ones the input offers and checks.
  const profile = launch.next?.agent ?? '';
  const catalog = useCoordinatorSkills(profile);
  const shared = useShared(state => state.shared);
  const shareProgress = useInputDraftSelector(draftKey, values => shared
    ? { shareReceipt: values.shareReceipt ?? '', completedUploads: values.completedUploads ?? '' } : NO_SHARE);
  useEffect(() => {
    if (!shared || draftLocked || files.attachments.disabled || useShared.getState().shared !== shared) return;
    const current = useDraftStore.getState().entries[draftKey];
    if (!current) return;
    const receipt = current.values.shareReceipt ? JSON.parse(current.values.shareReceipt) as { id: string; ops: string[] } : null;
    if (receipt?.id !== shared.id) {
      // Shared words are the person's; shared files alone leave the labels to the screen (lifecycle.ts).
      if (!mutateInput(draftKey, visible => {
        const { values } = (shared.text && edited(visible, doc => ({ ...doc, content: [...doc.content, ...textDocument(shared.text).content] }))) || { values: visible };
        return { ...values, shareReceipt: JSON.stringify({ id: shared.id, ops: shared.files.map(() => crypto.randomUUID()) }) };
      })) return;
      return; // The next store notification starts uploads only after the text and IDs have persisted.
    }
    const completed = new Set<string>(JSON.parse(current.values.completedUploads ?? '[]'));
    const remaining = receipt.ops.flatMap((id, at) => completed.has(id) ? [] : [{ id, file: shared.files[at]! }]);
    if (!remaining.length) { void acknowledgeShared(shared).catch(() => sendError(t('input.storageUnavailable'))); return; }
    files.attachments.add(remaining.map(item => item.file), remaining.map(item => item.id));
  }, [shared, files.attachments.disabled, draftLocked, draftKey, shareProgress.shareReceipt, shareProgress.completedUploads]);
  /**
   * Whether a send may go now: the one gate every way of sending meets. A press's intent (canPost) needs serve in reach,
   * no unadmitted copy of this same reader turn, a conversation and an AI that can take it (`launch.next`); the draft (the button, Enter, a report's swipe) needs that and
   * itself ready (canSend).
   */
  const closing = shownConversation.closing;
  const canPost = !unreachable && !!conversation && !closing && !!launch.next;
  const heldReady = useInputDraftSelector(draftKey, (_, doc) => heldReader ? readerSendReadiness(doc(), serverTasksFor(client) ?? [], null).ready : false);
  const canSend = canPost && !draftUnavailable && !shared && !recording && !storageUnavailable && !files.attachments.waiting
    && !pending && !heldReady;
  /**
   * A fixed request's check from the reader: resent as it was while unsettled; settled meanwhile (a snapshot holds it),
   * serve has it.
   */
  const recheck = (requestId: string, scope: SendScope) => () => {
    const entry = useDraftStore.getState().entries[outgoingKey(root, requestId)];
    if (entry && entry.values.stage !== 'accepted') void latestDeliver.current(requestId);
    else acknowledgeReaderSend(requestId, scope);
  };
  /**
   * The press, whatever is sent: `doc` (with its files, and what it means: a press's
   * `intent`, or the questions a draft's choices answer, `answers`) becomes a fixed request under the request ID in
   * `values` (outbox.ts), and `accept` is what it answers in the reader once it goes. The input's draft goes on in
   * the same write (`input`); an intent leaves the draft as it is. Null when it could not be kept.
   */
  const fix = (conversationId: string, doc: Document, attachments: string[],
    meaning: Pick<Fixed, 'intent' | 'answers'>,
    values: Record<string, string>, input?: { from: string }, card: ReaderCard | null = useSitting.getState().card) => {
    const fixed: Fixed = { conversationId, text: serialize(doc, skillMark(catalog)),
      skills: [...new Set(inlines(doc).flatMap(node => node.type === 'skillLabel' ? [node.attrs.name] : []))].sort(),
      attachments, ...(replyIn(doc) ? { replyTo: replyIn(doc)!.id } : {}), ...sentBadge(doc), ...meaning,
      ...(composing(values) && values.beganAt ? { beganAt: values.beganAt } : {}) };
    const requestId = values.requestId!, scope = { root, conversationId };
    const accept = captureReaderSubmission(fixed, doc, serverTasksFor(client) ?? [], requestId, scope, recheck(requestId, scope), card);
    if (accept.reader.some(reader => holdsReaderTurn(useDraftStore.getState().entries, root, reader))) return null;
    const frozen = freeze(root, fixed, values, input, accept.reader);
    if (!frozen) { sendError(t('input.storageUnavailable')); return null; }
    const admitted = accept() ? 'retired' as const : 'retained' as const;
    offerOutgoingUndo(root, frozen, surface);
    return admitted;
  };
  /**
   * Whether what is written goes as things stand, only read: what goes, else `goes: false`, `stale` when the operation in
   * its words no longer holds, which the person is told. Only the explicit retry may refresh the operation's guards.
   */
  const judgeSend = (explicitRetry = false) => {
    const refused = { goes: false, stale: false } as const, stale = { goes: false, stale: true } as const;
    const entries = useDraftStore.getState().entries, stored = entries[draftKey];
    const available = availableInput(entries, draftKey);
    const current = stored && available ? { ...stored, values: available } : stored;
    const doc = current ? draftDocument(current.values) : currentInputDraftDocument(draftKey);
    const attached = current ? attachmentsOf(current.values) : [];
    if (!current?.values.requestId || pendingInput(entries, root, draftKey) || !canSend || !conversation || !hasContent(doc, attached)) return refused;
    const goes = { goes: true, conversationId: conversation.id, values: current.values, doc, attached } as const;
    const operation = editableIntent(current.values, doc);
    if (operation.kind === 'none') return { ...goes, operation: null };
    if (operation.kind === 'invalid') return stale;
    const { intent, turn } = operation;
    const source = serverTasksFor(client)?.find(task => task.id === intent.task);
    const sourcePeople = source && readerPeopleFor(client, root, source.id);
    // Ordinary send retains the captured operation.
    if (!source || !sourcePeople || !canSendWrites(coordinatorWriteBasis({ intent })) || !explicitRetry && (
      source.hash !== intent.expectedTaskHash || !sameTurn(readerTurn(source), turn)
      || intent.expectedPlacementRevision !== crewOf(source.id, sourcePeople).responsible?.revision)) return stale;
    return { ...goes, operation: { intent, source, sourcePeople } };
  };
  /**
   * What is written becomes a fixed request while the draft remains until admission, in one storage write; then it goes
   * (deliverOutgoing). Every way of sending it (the button, its keys, a report's swipe) comes here. `way` is how: from the
   * input itself, which stays on its card with the input open unless auto-swipe is on (swipesOnSend); a swipe that
   * finishes the card; or a press's intent sent again (its explicit retry). Those two always leave.
   */
  const send = (way: 'input' | 'finish' | 'retry' = 'input', by: 'button' | 'key' = 'button'): ReaderAdmission => {
    const explicitRetry = way === 'retry';
    const judged = judgeSend(explicitRetry);
    if (!judged.goes) {
      if (judged.stale) sendError(t('forms:reportForm.chooseAgain'));
      return 'rejected';
    }
    const { conversationId, values, doc, attached, operation } = judged;
    const retryIntent = operation && (explicitRetry
      ? retryReaderIntent(operation.intent, operation.source, operation.sourcePeople) : operation.intent);
    // Staying, the card answered is kept out of the submission's departure: it is neither stamped nor left.
    const card = useSitting.getState().card, stays = way === 'input' && !swipesOnSend();
    // Its choices retain their original question and shown versions for the coordinator to interpret.
    const local = fix(conversationId, doc, attached.map(file => file.name), { ...answeredQuestions(doc), ...retryIntent ? { intent: retryIntent } : {} }, values, {
      from: draftKey }, stays ? null : card);
    if (!local) return 'rejected';
    const view = useViewStore.getState();
    expectWorkAfterSend(stays && !own && card && onScreen(card, card.taskId) && view.reader.pane === 'task'
      && !view.image && !view.view ? card.taskId : undefined, values.requestId!);
    // How it was sent (a swipe counts itself, as the gesture); and the sends kept on the card, auto-swipe being off.
    if (way === 'input') { countUse(by === 'key' ? 'send.key' : 'send.button'); if (stays) countUse('send.pinned'); }
    notify.dismiss(SEND_ERROR); setLong(false); setTall(false);
    // Sent is handed over: where it goes down by itself, the input goes down to its one line (shown, or staying, it stays).
    if (!shownNow.current && !stays && goesDownByItself()) useConversation.getState().setOpen(false);
    // Staying, the open input keeps the focus for the next words, whichever of its ways sent (its button takes it).
    else if (stays && useConversation.getState().open) focusCoordinator();
    return local;
  };
  /**
   * A press of the input's own button or key. What can go leaves the field in the first frame; sending it, which draws
   * the conversation, the list and the rest again, follows, judged again against what is so then. What cannot go is left
   * as it is, and `send` says why at once.
   */
  const form = useRef<HTMLFormElement>(null);
  const sending = useRef<(() => void) | null>(null);
  useEffect(() => () => sending.current?.(), []);
  const pressSend = (by: 'button' | 'key') => {
    const at = form.current;
    if (!at || sending.current) return;
    if (!judgeSend().goes) return void send('input', by);
    at.setAttribute('data-sending', '');
    // The button took the focus from the words. An input that stays open gets it back within the press, which is what
    // keeps a phone's keyboard up.
    if (!swipesOnSend() && useConversation.getState().open) at.querySelector<HTMLElement>('[data-one-input]')?.focus({ preventScroll: true });
    sending.current = onceShownOrMovedOn(() => {
      sending.current = null;
      // Gone or not, what the field then holds is seen.
      try { latestSend.current('input', by); } finally { at.removeAttribute('data-sending'); }
    });
  };
  /**
   * An intent pressed in the reader (reader-send's sendIntent): its one line (`text`) and the intent go as a message of
   * their own, fixed and sent as the draft is, while what is written in the input stays there.
   */
  const post = (intent: SentIntent, card: ReaderCard | null, text: string): ReaderAdmission => {
    if (!canSendWrites(coordinatorWriteBasis({ intent })) || !canPost || !conversation) return "rejected";
    const current = useDraftStore.getState().entries[draftKey];
    const operation = current ? editableIntent(current.values, draftDocument(current.values)) : null;
    if (operation?.kind === 'intent' && operation.intent.task === intent.task && operation.intent.action === intent.action) return send('retry');
    const requestId = crypto.randomUUID(), doc = textDocument(text);
    return fix(conversation.id, doc, [], { intent }, { doc: JSON.stringify(doc), requestId }, undefined, card) ?? 'rejected';
  };
  const place = { root, client, surface, draw: shownConversation.send };
  const deliver = (requestId: string, keepalive?: boolean, leaving?: boolean) => deliverOutgoing(place, requestId, keepalive, leaving);
  const latestDeliver = useRef(deliver);
  latestDeliver.current = deliver;
  useEffect(() => { if (!unreachable && !closing && next) void latestDeliver.current(next); }, [next, unreachable, closing]);
  useEffect(() => {
    const resend = (requestId: string, keepalive?: boolean, leaving?: boolean) => latestDeliver.current(requestId, keepalive, leaving);
    const cancelled = (requestId: string) => cancelLocalReaderSend(requestId, { root, conversationId: useConversation.getState().conversation?.id ?? '' });
    useOutbox.setState({ resend, cancelled });
    const leaving = () => flushLeavingOutbox(root);
    surface.defaultView?.addEventListener('pagehide', leaving);
    return () => { surface.defaultView?.removeEventListener('pagehide', leaving); if (useOutbox.getState().resend === resend) useOutbox.setState({ resend: null, cancelled: undefined }); };
  }, []);
  // The button's short waits (serve reached again, the last message's admission) do not dim it; a press in one sends once
  // the wait ends, what was written then and no more: written on since, it is not sent (useSteadyControl). Having
  // nothing to send shows at once, as does a draft storage that refuses writes, which lasts for the page.
  const steady = useSteadyControl(!canSend, () => writtenIn(currentInputDraftValues(draftKey)));
  const shownNow = useRef(shown);
  shownNow.current = shown;
  const latestSend = useRef(send);
  latestSend.current = send;
  // The folded input uses this same sender and readiness gate, independently of the reader's current card.
  useEffect(() => {
    const action = canSend ? () => latestSend.current() : null;
    useReaderSend.setState(state => state.sendDraft === action ? state : { sendDraft: action });
    return () => { useReaderSend.setState(state => state.sendDraft === action ? { sendDraft: null } : state); };
  }, [canSend]);
  // An intent goes whatever is written or recorded in the input (canPost).
  const latestPost = useRef(post);
  latestPost.current = post;
  useEffect(() => {
    const action = canPost ? (intent: SentIntent, card: ReaderCard | null, text: string) => latestPost.current(intent, card, text) : null;
    useReaderSend.setState(state => state.post === action ? state : { post: action });
    return () => { useReaderSend.setState(state => state.post === action ? { post: null } : state); };
  }, [canPost]);
  const revision = useReaderSend(state => state.revision);
  // The card's open question as read, fixed when asked.
  const cardQuestion = cardTask && userTurn(cardTask.ball)?.questionId;
  const cardAsked = useReaderUserQuestion(root, cardTask?.id, cardQuestion)?.decide;
  const cardReadiness = useInputDraftSelector(draftKey, (_, doc) => {
    if (!canSend || !activeCardId) return NO_READINESS;
    const readiness = readerSendReadiness(doc(), serverTasksFor(client) ?? [], cardAsked === undefined ? null : decideOf(cardAsked));
    return { ready: readiness.ready, missingKey: readiness.missing ? JSON.stringify(readiness.missing) : '' };
  });
  const answerTasks = cardReadiness.ready ? activeCardId! : '';
  const missingKey = cardReadiness.missingKey;
  useEffect(() => {
    const action = answerTasks ? { tasks: answerTasks.split(' '), run: () => latestSend.current('finish') } : null;
    const nextMissing: MissingAnswer | null = missingKey ? JSON.parse(missingKey) : null;
    useReaderSend.setState(state => {
      const sameMissing = state.missing === nextMissing || !!state.missing && !!nextMissing && JSON.stringify(state.missing) === missingKey;
      return state.action === action && sameMissing ? state : { action, missing: nextMissing };
    });
    return () => {
      useReaderSend.setState(state => state.action === action && (action !== null || state.missing !== null) ? { action: null, missing: null } : state);
    };
  }, [canSend, answerTasks, missingKey, revision]);
  const answerDraft = !!draftFacts.answeredKey;
  const content = draftFacts.hasWords || files.attachments.attached.length > 0;
  const primary = useCoordinatorAction(launch, unreachable, answerDraft ? 'answer' : content ? 'message' : 'empty');
  const placeholder = useInputPlaceholder(draftKey);
  const newSnippets = useNewSnippets();
  // One height for the whole row (inputTool): its marks, the model and the round action stand on one centre line, 4px
  // apart under a pointer; a finger's 44px faces already keep their room. Too narrow for them all (large text on a
  // phone), what is at the end goes onto a line of its own, on the right, rather than the model narrowing to nothing.
  const action = cn('size-8 flex-none p-0', inputFinger);
  // The row keeps 8px inside the frame, under a pointer as under a finger, so the send action stands as far from the
  // frame's bottom as from its side. The words above start where the row's first mark does (LabelEditor).
  // Its words (the # and / tools' signs, the AI's name, a recording's state) are each boxed to their
  // capitals (cap-box), so centring them puts their letters on the marks' centre line, whatever the font's room above
  // and below.
  const row = COMPOSER_TOOLS_ROW;
  const tool = inputTool;
  return <div data-one-input-area data-input-tall={tall || undefined} className="flex min-h-0 shrink flex-col border-t border-line bg-raised p-2">
    {/* What stands over the words is what lasts about them (a draft that cannot be kept, notify.ts); a send that did not
        go is said by its toast (sendError), as a failed read is (coordinator.ts). */}
    {storageUnavailable && <FieldError className="mt-0 mb-1 text-xs">{t('input.storageUnavailable')}</FieldError>}
    <form ref={form} className={cn('flex min-h-0 flex-col', SENDING)} onSubmit={e => { e.preventDefault(); pressSend('button'); }}>
      {/* The frame is as wide as the coordinator; what is written and its moves stand in the column the conversation is read
          in (reading-column.ts), so a line written and a line read are one measure. */}
      <div data-composer-frame data-input-long={long || undefined} className={cn(COMPOSER_FRAME_CLASS, EXPAND_ROOM, files.frame.dropping && 'ring-2 ring-ink')}
        onPaste={files.onPaste}>
        <div data-reading-column className={cn(COLUMN.body, 'flex min-h-0 flex-1 flex-col [&>[data-attachments]]:flex-none', CARDS_ROOM)}>
        {files.frame.files}
        {long && <button type="button" aria-label={t(tall ? 'input.shrink' : 'input.expand')} onMouseDown={e => e.preventDefault()} onClick={() => setTall(v => !v)} className="absolute top-3 right-3 z-1 grid size-6 narrow:top-4 narrow:right-4.5 pointer-coarse:top-4 pointer-coarse:right-4.5 place-items-center rounded-control bg-raised text-muted hover:bg-hover"><Icon name={tall ? 'up' : 'expand'} className="size-3.5" /></button>}
        <DeferredLabelEditor draftKey={draftKey} catalog={catalog} disabled={recording || !writing} attaching={!files.attachments.disabled} placeholder={placeholder} onSend={() => pressSend('key')} tall={tall} onLong={setLong} editorRef={editor} triggerRef={trigger} activateWhen={listen || recording} partial={voice.partial ? { at: voice.at, text: voice.partial } : undefined} />
        {recording ? <div data-voice-recording data-voice-state={voice.state} className={row}>
          <button type="submit" data-ask-send disabled aria-label={t('coordinatorCard.send')} className="sr-only" />
          <button type="button" className={tool} aria-label={t('input.cancelVoice')} onClick={voice.cancel}><Icon name="close" className="size-4" /></button>
          {voice.state === 'recording' && <i className="mr-1 size-2 flex-none rounded-full bg-error" />}
          <span role="status" className="cap-box whitespace-nowrap text-sm">{t(voice.state === 'connecting' ? 'reader:voiceInput.connecting' : voice.state === 'recording' ? 'input.recording' : 'input.transcribing')}</span>
          {voice.state === 'recording' && <span data-voice-elapsed className="ml-1 cap-box text-xs text-muted tabular-nums">{Math.floor(voice.seconds / 60)}:{String(voice.seconds % 60).padStart(2, '0')}</span>}
          <span className="min-w-0 flex-1">{voice.state === 'recording' && <span data-voice-waveform className="mx-1 flex h-5 items-center gap-0.5 overflow-hidden" aria-hidden="true">{[4, 9, 16, 8, 12, 20, 10, 6].map((height, at) => <i key={at} style={{ height }} className="w-0.5 flex-none bg-muted motion-safe:animate-recording" />)}</span>}</span>
          <Button type="button" className={action} aria-label={t('reader:voiceInput.stop')} onClick={voice.stop} disabled={voice.state === 'finalizing'}><Icon name="check" className="size-4" /></Button>
        </div> : <div className={row}>
          {files.frame.attach}
          <button type="button" className={tool} disabled={!writing} aria-label={t('input.tasks')} data-input-trigger="#" onClick={() => trigger.current?.('#')}><span className="cap-box">#</span></button>
          <button type="button" className={tool} disabled={!writing} aria-label={t('input.skills')} data-input-trigger="/" onClick={() => trigger.current?.('/')}><span className="cap-box">/</span></button>
          <button type="button" className={cn(tool, 'relative')} disabled={!writing} aria-label={t(newSnippets ? 'input.snippetsNew' : 'input.snippets')} data-input-trigger=";" onClick={() => trigger.current?.(';')}><span className="cap-box">;</span>
            {/* A snippet an AI added that no list has shown yet: a dot at the mark's top right. */}
            {newSnippets && <span data-snippets-new aria-hidden="true" className="absolute top-1 right-1 size-2 rounded-full bg-accent narrow:top-2 narrow:right-2 pointer-coarse:top-2 pointer-coarse:right-2" />}</button>
          {/* Initial release: {voice.enabled && content && <VoiceInput voice={voice} disabled={unreachable} className={inputFinger} />} */}
          <span className="min-w-0 flex-1 self-stretch narrow:flex-none pointer-coarse:flex-none" />
          {/* What the send goes to (the coordinator's AI and usage) stands beside it, whatever its width: it takes the room it
              needs before the ground does (grow-9), and keeps at least a finger's width beside the send (basis-22): narrower
              than that, the two go to the next line together. */}
          <span className="ml-auto flex min-w-min max-w-max grow-9 basis-22 items-center justify-end gap-1 max-[23.24rem]:gap-0">
          {launch.ready && <span className="flex min-w-8 flex-1 narrow:min-w-11 pointer-coarse:min-w-11"><CoordinatorStatus next={launch.next} contextOnly={primary === 'setup' || !launch.next && unreachable} /></span>}
          <span className="flex flex-none">
            <CoordinatorPrimaryAction type="submit" action={primary} className={action}
              // The Enter-to-send hint shows only after a long hover on this button, not on the input.
              title={primary === 'checking' ? undefined : t(closing ? 'coordinatorCard.clearingHint' : inputHintTitleKey(surface))}
              {...!closing && primary !== 'checking' && SLOW_TIP}
              disabled={launch.ready && !launch.next || steady.disabled || !content || storageUnavailable}
              onClick={steady.press()} />
          </span>
          </span>
        </div>}
        </div>
      </div>
    </form>
  </div>;
});
