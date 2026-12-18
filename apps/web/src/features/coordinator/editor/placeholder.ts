import type { TFunction } from 'i18next';
import { isFinished } from '@alpacawork/contract/branch';
import { useTranslation } from 'react-i18next';
import { useSettingsFaceKind } from '@/features/panels/settings-face';
import { useSettingsGuidance } from '@/features/panels/settings-guidance';
import { useViewStore } from '@/state/view-store';
import { automationIn } from './document';
import { useInputDraftSelector } from './draft';
import { useReferenceRow } from '@/data/queries';
import { useProjectMarks } from '@/data/project-marks';
import type { Document } from './document';

/** What a label in the draft names, as its hint says it: a project, a finished Task (more words continue it), or a Task. */
export type LabelKind = 'project' | 'finished' | 'task';

type PlaceholderSignals = { automationId: string | undefined; first: string | undefined; multiple: boolean };

function placeholderSignals(doc: Document): PlaceholderSignals {
  const badge = automationIn(doc);
  let first: string | undefined;
  let multiple = false;
  for (const block of doc.content) {
    for (const node of block.content ?? []) {
      if (node.type !== 'taskLabel') continue;
      if (first === undefined) first = node.attrs.id;
      else if (node.attrs.id !== first) { multiple = true; break; }
    }
    if (multiple) break;
  }
  return { automationId: badge?.id, first, multiple };
}

function formatPlaceholder(signals: PlaceholderSignals, t: TFunction<'ui'>, kindOf: (id: string) => LabelKind, folded = false, automations = false): string {
  if (signals.automationId) return t('ui:input.placeholderAutomation', { id: signals.automationId });
  if (signals.first !== undefined && signals.multiple) return t('ui:input.placeholderTasks', { id: signals.first });
  if (signals.first === undefined) return t(automations ? 'ui:input.placeholderAutomations' : folded ? 'ui:input.placeholderFolded' : 'ui:input.placeholder');
  switch (kindOf(signals.first)) {
    case 'project': return t('ui:input.placeholderProject');
    case 'finished': return t('ui:input.placeholderContinue');
    case 'task': return t('ui:input.placeholderTask', { id: signals.first });
  }
}

/**
 * The input's hint for its draft, on either surface. Reads only the badge/label signals that determine the hint,
 * so ordinary typing never redraws the caller. The first label's kind is read as that label draws itself: a
 * project by its mark, a Task by the row its face shows (useReferenceRow), which a finished Task the list no longer
 * holds still has.
 */
export function useInputPlaceholder(draftKey: string, folded = false): string {
  const { t } = useTranslation('ui');
  const settingsOpen = useSettingsFaceKind() !== null;
  const guidance = useSettingsGuidance();
  const marks = useProjectMarks();
  const automations = useViewStore(state => state.automations !== null);
  const signals = useInputDraftSelector(draftKey, (_, doc) => placeholderSignals(doc()));
  const { task } = useReferenceRow(signals.first ?? '');
  if (guidance) return guidance.placeholder;
  return formatPlaceholder(signals, t, (id) => marks.has(id) ? 'project'
    : task?.id === id && isFinished(task.state) ? 'finished' : 'task', folded, automations && !settingsOpen);
}

/**
 * Both input surfaces say the Task labels in the draft, independently of the task being viewed. One project says so:
 * its label already names it. One finished Task says that what is written continues it.
 */
export function inputPlaceholder(doc: Document, t: TFunction<'ui'>, kindOf: (id: string) => LabelKind, folded = false, automations = false): string {
  return formatPlaceholder(placeholderSignals(doc), t, kindOf, folded, automations);
}
