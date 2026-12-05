import { analysisModelsViewSchema, type AnalysisModelsView } from '@alpacawork/contract/analysis';

type Stage = AnalysisModelsView['stages'][number];
const pass = ({ count, rate }: Stage['recent']) => rate === null ? 'no verdicts' : `${(rate * 100).toFixed(0)}% (${count})`;
const rung = (row: Stage['current']) => row ? `${row.model}#${row.effort}` : 'configuration order';

export function formatModels(value: unknown): string {
  const { enabled, catalog, ladder, excluded, stages, reviewChecks, changes } = analysisModelsViewSchema.parse(value);
  return [
    `Automatic model selection ${enabled ? 'on' : 'off'}`,
    `Catalog ${catalog.version === null ? 'not downloaded' : `v${catalog.version} (${catalog.fetchedAt})`}` +
      (catalog.checking ? ' · checking' : '') + (catalog.checkedAt ? ` · checked ${catalog.checkedAt}` : '') +
      (catalog.failure ? ` · ${catalog.failure}` : ''),
    ...ladder.map(row => `  ${row.agent} · ${rung(row)}${row.assumed ? ' (alias)' : ''} · USD ${row.cost.toFixed(3)}/1M`),
    ...excluded.map(row => `  ${row.agent} · ${row.model} · ${row.reason.replaceAll('_', ' ')}`),
    ...stages.flatMap(stage => [
      '',
      `${stage.stage}: ${rung(stage.current)} · ${stage.reason.replaceAll('_', ' ')} · ${pass(stage.recent)} · starting point ${pass(stage.startingPoint)}`,
      `  ${stage.jobs} jobs · ${stage.pending} pending · ${stage.fixes} fixes · ${stage.redos} redos`,
      `  ${(stage.elapsedMs / 1000).toFixed(0)} s to acceptance for ${stage.acceptedJobs} jobs · USD ${stage.costUsd.toFixed(4)} for ${stage.pricedJobs} priced jobs`,
      ...stage.areas.filter(area => area.evidence.count > 0).map(area => `  ${area.area}: ${pass(area.evidence)}`),
    ]),
    ...(reviewChecks.since ? ['', `Since ${reviewChecks.since} across tasks with automatic choices: ${reviewChecks.checklistNg} checklist NG · ${reviewChecks.fixes} fixes`] : []),
    ...(changes ? [
      '',
      ...changes.selections.map(change => `${change.at} ${change.stage} ${change.direction}: ${change.before.model}#${change.before.effort} → ${change.model}#${change.effort}`),
      ...changes.catalog.map(change => `${change.at} catalog v${change.version}: ${change.id} ${!change.before ? 'added' : !change.after ? 'removed' : 'updated'}`),
    ] : []),
  ].join('\n');
}
