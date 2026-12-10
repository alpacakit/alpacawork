import type { TFunction } from 'i18next';
import { isFinished } from '@alpacawork/contract/branch';
import { useTranslation } from 'react-i18next';
import { useViewStore } from '@/state/view-store';
import { automationIn } from './document';
import { useReferenceRow } from '@/data/queries';
import { useProjectMarks } from '@/data/project-marks';
import type { Document } from './document';

/** What a label in the draft names, as its hint says it: a project, a finished Task (more words continue it), or a Task. */
export type LabelKind = 'project' | 'finished' | 'task';

/**
 * The input's hint for its draft, on either surface. The first label's kind is read as that label draws itself: a
 * project by its mark, a Task by the row its face shows (useReferenceRow), which a finished Task the list no longer
 * holds still has.
 */
export function useInputPlaceholder(doc: Document, folded = false): string {
  const { t } = useTranslation('ui');
  const marks = useProjectMarks();
  const automations = useViewStore(state => state.automations !== null);
  const first = firstLabel(doc);
  const { task } = useReferenceRow(first ?? '');
  return inputPlaceholder(doc, t, (id) => marks.has(id) ? 'project'
    : task?.id === id && isFinished(task.state) ? 'finished' : 'task', folded, automations);
}
const labels = (doc: Document) => doc.content.flatMap(block => (block.content ?? []).flatMap(node => node.type === 'taskLabel' ? [node.attrs.id] : []));
const firstLabel = (doc: Document): string | undefined => labels(doc)[0];

/**
 * Both input surfaces say the Task labels in the draft, independently of the task being viewed. One project says so:
 * its label already names it. One finished Task says that what is written continues it.
 */
export function inputPlaceholder(doc: Document, t: TFunction<'ui'>, kindOf: (id: string) => LabelKind, folded = false, automations = false): string {
  const badge = automationIn(doc);
  if (badge) return badge.id === 'new' ? t('ui:input.placeholderNewAutomation') : t('ui:input.placeholderAutomation', { id: badge.id });
  const first = firstLabel(doc);
  if (first !== undefined && labels(doc).some(id => id !== first)) return t('ui:input.placeholderTasks', { id: first });
  if (first === undefined) return t(automations ? 'ui:input.placeholderAutomations' : folded ? 'ui:input.placeholderFolded' : 'ui:input.placeholder');
  switch (kindOf(first)) {
    case 'project': return t('ui:input.placeholderProject');
    case 'finished': return t('ui:input.placeholderContinue');
    case 'task': return t('ui:input.placeholderTask', { id: first });
  }
}
