import { draftKey, openStoredDraft, transferDraft } from '@/features/forms/draft-store';
import { aboutAutomation, automationIn, documentSchema, draftDocument, emptyDocument, filterDocument, inlines, replyIn, replyTo, sameAnswer, toggleAnswer } from './document';
import { badged, composing, wrote } from './lifecycle';

export const EMPTY_DOC_JSON = JSON.stringify(emptyDocument());
export const EMPTY_INPUT_VALUES: Readonly<Record<string, string>> = Object.freeze({ doc: EMPTY_DOC_JSON, phase: 'prepared' });

const initialCoordinatorDraft = (values?: Record<string, string>) => ({
  values: { doc: EMPTY_DOC_JSON, phase: 'prepared', requestId: crypto.randomUUID(), ...values },
});

/**
 * The single opener for a coordinator draft entry (both on input mount and on first write before mount).
 * Delegates storage opening and revision ownership to `openStoredDraft`.
 */
export function openCoordinatorDraft(key: string, values?: Record<string, string>): boolean {
  return openStoredDraft(key, () => initialCoordinatorDraft(values));
}

/**
 * The single owner of transferring a `'loading'` coordinator draft into an arrived conversation for the same workspace
 * root. Called explicitly by `coordinator.ts` once conversation scope transitions settle outbox recovery.
 */
export function receiveCoordinatorConversation(root: string, conversationId: string): void {
  if (!root || !conversationId || conversationId === 'loading') return;
  const sourceKey = draftKey(root, 'coordinator', 'loading');
  const targetKey = draftKey(root, 'coordinator', conversationId);
  transferDraft(sourceKey, targetKey, (source, target) => {
    if (!target || target.status === 'saved') return source;
    const incoming = draftDocument(source.values);
    const current = draftDocument(target.values);
    const badge = automationIn(incoming);
    // A badge chosen while loading, with nothing written yet, joins a draft that has none.
    if (!composing(source.values)) return !badge || automationIn(current) ? target
      : { ...target, values: composing(target.values) ? { ...target.values, phase: 'composing', doc: JSON.stringify(aboutAutomation(current, badge)) } : badged(target.values, badge) ?? target.values };
    const answers = inlines(incoming).filter(node => node.type === 'answerLabel');
    let merged = filterDocument(current, node => node.type !== 'answerLabel' || !answers.some(next => next.type === 'answerLabel' && sameAnswer(next.attrs, node.attrs)));
    for (const next of answers) if (next.type === 'answerLabel') {
      const task = inlines(incoming).find(node => node.type === 'taskLabel' && node.attrs.id === next.attrs.task);
      merged = toggleAnswer(merged, task?.type === 'taskLabel' ? task.attrs : { id: next.attrs.task, title: '' }, next.attrs);
    }
    const words = filterDocument(incoming, node => node.type !== 'replyLabel' && node.type !== 'automationLabel' && node.type !== 'answerLabel' && (node.type !== 'taskLabel' || !answers.some(answer => answer.type === 'answerLabel' && answer.attrs.task === node.attrs.id)));
    if (inlines(words).some(node => node.type !== 'hardBreak')) merged = { ...merged, content: [...merged.content, ...words.content] };
    const reply = replyIn(incoming);
    if (reply && !replyIn(merged)) merged = replyTo(merged, reply);
    if (badge && !automationIn(merged)) merged = aboutAutomation(merged, badge);
    return { ...target, values: wrote(target.values, { ...target.values, phase: 'composing', doc: JSON.stringify(documentSchema.parse(merged)) },
      source.values.beganAt ? Date.parse(source.values.beganAt) : undefined) };
  });
}
