import { requestStageSchema } from '@alpacawork/contract';
import type { AnalysisModelsInput, AnalysisModelsView } from '@alpacawork/contract/analysis';
import { ControlStore } from '@alpacawork/db';
import { readAgentsSettings } from '../agents-settings.js';
import { catalogChanges, catalogVersions, checkCatalog } from './catalog.js';
import { ModelEvidence } from './evidence.js';
import { modelCandidates, modelLadder } from './ladder.js';
import { chooseModelRung, passRate } from './selection.js';

export function analysisModels(root: string, input: AnalysisModelsInput, project: string | null): AnalysisModelsView {
  const settings = readAgentsSettings(root);
  if (!settings.ok) throw settings.error;
  const config = settings.config;
  const enabled = config.automaticModelSelection === true;
  const store = new ControlStore(root, { busyTimeoutMs: 1000 }, true);
  try {
    return store.read(db => {
      const versions = catalogVersions(db), version = versions.at(-1) ?? null;
      const candidates = modelCandidates(root, db, config);
      const status = checkCatalog(root, enabled, version, candidates.flatMap(row => row.id ? [row.id] : []));
      const { ladder, excluded } = modelLadder(config, candidates, version?.models ?? []);
      const evidence = new ModelEvidence(root, db, project);
      const open = ladder.map(() => true);
      const selections: NonNullable<AnalysisModelsView['changes']>['selections'] = [];
      const stages = requestStageSchema.options.map(stage => {
        const history = evidence.history(stage, versions, input.changes === true, ladder);
        const plan = chooseModelRung(ladder, stage, history.evidence, open, open);
        const current = plan.current;
        const rungs = ladder.map(({ model, effort }, index) => ({ model, effort, evidence: plan.windows[index]! }));
        for (const change of history.changes) {
          const before = rungs.findIndex(row => row.model === change.before.model && row.effort === change.before.effort);
          const after = rungs.findIndex(row => row.model === change.model && row.effort === change.effort);
          selections.push({ stage, ...change, direction: before < 0 || after < 0 ? 'unknown' : after > before ? 'down' : 'up' });
        }
        return { stage, current: current ? { model: current.model, effort: current.effort } : null,
          reason: !enabled ? 'disabled' as const : plan.reason === 'trial' ? (current === ladder[0] ? 'starting_point' as const : 'current' as const) : plan.reason,
          recent: current ? plan.windows[ladder.indexOf(current)]! : passRate([]), startingPoint: plan.windows[0] ?? passRate([]),
          areas: [...history.areas].map(([area, verdicts]) => ({ area, evidence: passRate(verdicts) })),
          rungs, jobs: history.jobs, pending: history.pending, fixes: history.fixes, redos: history.redos,
          acceptedJobs: history.acceptedJobs, elapsedMs: history.elapsedMs, costUsd: history.cost, pricedJobs: history.pricedJobs };
      });
      return { enabled, ladder, excluded, stages, reviewChecks: evidence.reviewChecks(), catalog: { version: version?.version ?? null,
        fetchedAt: version?.fetchedAt ?? null, ...status },
        ...(input.changes && { changes: { selections: selections.sort((a, b) => a.at.localeCompare(b.at)), catalog: catalogChanges(versions) } }) };
    });
  } finally { store.close(); }
}
