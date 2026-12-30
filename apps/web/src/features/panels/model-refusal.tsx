import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { modelRuleId, modelRuleRowSchema, type ModelRuleKey, type ModelRuleView } from '@alpacawork/contract';
import type { ModelSaveRefusal, modelTable, Scope } from './model-draft';

type Projects = readonly { id: string; title: string; parentId?: string | null }[];

/** A scope and those it takes its rules from, nearest first. */
export function scopeChain(scope: Scope, projects: Projects): Scope[] {
  const chain: Scope[] = [];
  for (let current = scope; current; current = projects.find(item => item.id === current)?.parentId ?? null) chain.push(current);
  return [...chain, null];
}

/** What the screen calls the places and work rows that rules are about. */
export function modelPlaces(t: TFunction<'panels'>, views: readonly ModelRuleView[], table: ReturnType<typeof modelTable>, projects: Projects) {
  const project = (id: Scope) => id ? projects.find(item => item.id === id)?.title ?? id : t('models.global');
  return {
    project,
    work: table.path,
    /** A row's name as it is saved, whatever is being edited. */
    row: (key: ModelRuleKey) => {
      const saved = views.find(view => modelRuleId(view.key) === modelRuleId(key))?.active;
      return saved && key.kind === 'row' ? modelRuleRowSchema.parse(saved.content).name : undefined;
    },
    rule: (key: ModelRuleKey) => {
      const label = key.work ? table.path(key.work) : key.kind === 'order' && key.coordinator
        ? t('agentSettings.coordinatorStack.title') : t('models.default');
      const target = key.kind === 'order' ? key.target : null;
      return [project(key.project), label, target?.kind === 'folder' ? target.folder : target?.check].filter(Boolean).join(' › ');
    },
  };
}

/** The rule to change for the save to go through; none where what stands in the way is no rule (a task's agent). */
export function refusalDestination(refusal: ModelSaveRefusal): { key: ModelRuleKey; field?: string } | undefined {
  if (refusal.kind === 'work_in_use') {
    const reference = refusal.children?.[0] ?? refusal.checks?.[0] ?? refusal.overrides?.[0] ?? refusal.orders?.[0];
    return reference ? { key: reference, field: 'rule' } : undefined;
  }
  // Two rows want one name, and the one that has it is the one there to rename: the other was not saved.
  const key = refusal.kind === 'duplicate_work_name' && refusal.row || refusal.key;
  return key && { key };
}

/** Why the server saved nothing, and what to change, said alike where rules are edited and where a change is undone. */
export function ModelRefusalText({ refusal, places, restoring, sentName }: {
  refusal: ModelSaveRefusal; places: ReturnType<typeof modelPlaces>;
  /** An earlier content was being put back, whose own values are not there to be edited. */
  restoring: boolean;
  /** The name a refused row was sent with, for where the row already holding it cannot be read. */
  sentName?: string;
}) {
  const { t, i18n } = useTranslation('panels');
  const list = (names: readonly string[]) => new Intl.ListFormat(i18n.resolvedLanguage).format([...new Set(names)]);
  switch (refusal.kind) {
    case 'duplicate_work_name': {
      const name = refusal.row && (places.row(refusal.row) ?? sentName);
      return <>
        {refusal.row && name && t('models.duplicateAt', { place: places.project(refusal.row.project), name })}
        {restoring ? <p>{t('models.restoreDuplicateName')}</p> : !name && t('models.duplicateName')}
      </>;
    }
    case 'invalid_work_parent': return t('models.invalidParent');
    case 'work_parent_changed': return t('models.changedParent');
    case 'unavailable_models': return t('models.unavailableModels', { names: list(refusal.models.map(({ agent }) => agent)) });
    case 'no_launch_candidates': {
      const { invalid, candidates } = refusal.availability;
      const names = [...invalid, ...candidates].map(({ agent }) => agent);
      return restoring && names.length ? t('models.unavailableModels', { names: list(names) })
        : t('models.noLaunchCandidates', { place: t('models.quotedName', { name: refusal.key ? places.rule(refusal.key) : places.project(null) }) });
    }
    case 'work_in_use': {
      const work = places.work(refusal.work);
      if (refusal.orders?.length) return t('models.workUnavailable', { work });
      const groups = [
        ['models.workInUseChildren', refusal.children?.map(key => places.row(key) ?? places.rule(key))],
        ['models.workInUseChecks', refusal.checks?.map(places.rule)],
        ['models.workInUseOverrides', refusal.overrides?.map(key => places.project(key.project))],
        ['models.workInUseTasks', refusal.placements?.map(placement => placement.task)],
      ] as const;
      return <>
        {t('models.workInUse', { work })}
        <ul className="my-1 grid gap-0.5">
          {groups.map(([label, values]) => !!values?.length && <li key={label}>{t(label, { names: list(values) })}</li>)}
        </ul>
      </>;
    }
  }
}
