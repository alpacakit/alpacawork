import { MODEL_SELECTION, requestStageSchema } from '@alpacawork/contract';
import type { AnalysisModelsInput, AnalysisModelsView } from '@alpacawork/contract/analysis';
import { ControlStore } from '@alpacawork/db';
import { readAgentsSettings } from '../agents-settings.js';
import { defaultAiStack } from '../ai-stack.js';
import { catalogChanges, catalogVersions, checkCatalog } from './catalog.js';
import { ModelEvidence } from './evidence.js';
import { modelCandidates, modelLadder } from './ladder.js';
import { modelProject, modelProjects } from './project.js';
import { chooseModelRung, passRate, type StageEvidence } from './selection.js';

/** Only the uninterrupted passes at the current model, newest first, count towards another trial. */
export function consecutiveModelPasses(recent: StageEvidence['recent'], current: number) {
  if (current < 0) return 0;
  let passes = 0;
  for (const job of recent.slice(0, MODEL_SELECTION.passesBeforeTrial)) {
    if (job.rung !== current || job.verdict.score !== 1) break;
    passes++;
  }
  return passes;
}

export function analysisModels(root: string, input: AnalysisModelsInput, readScope: string | null): AnalysisModelsView {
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
      const configured = !enabled && ladder.length === 0 ? defaultAiStack(config)[0] : undefined;
      const configuredModel = configured?.values.model;
      const configuredId = configuredModel && candidates.find(row => row.agent === configured?.agent && row.model === configuredModel)?.id;
      const configuredStart = configuredModel ? { model: configuredModel, effort: configured?.values.effort ?? null } : null;
      const open = ladder.map(() => true);
      const selections: NonNullable<AnalysisModelsView['history']>['selections'] = [];
      const projectIds = readScope === null ? modelProjects(db) : [modelProject(root, db, readScope)];
      const projects = projectIds.map(project => {
        const evidence = new ModelEvidence(root, db, project);
        const stages = requestStageSchema.options.map(stage => {
          const history = evidence.history(stage, versions, input.history === true, ladder);
          const plan = chooseModelRung(ladder, stage, history.evidence, open, open);
          const current = enabled ? plan.current : ladder[0] ?? null;
          const currentIndex = current === null ? -1 : ladder.indexOf(current);
          const configuredEvidence = configuredStart ? (history.otherSettings.find(row =>
            row.model === configuredId && row.effort === configuredStart.effort && row.verdicts.length > 0) ??
            history.otherSettings.find(row => row.model === configuredStart.model && row.effort === configuredStart.effort)) : undefined;
          const startingPoint = plan.windows[0] ?? passRate(configuredEvidence?.verdicts ?? []);
          const rungs = ladder.map(({ model, effort }, index) => ({ model, effort, inLadder: true, evidence: plan.windows[index]! }));
          for (const change of history.changes) {
            const before = rungs.findIndex(row => row.model === change.before.model && row.effort === change.before.effort);
            const after = rungs.findIndex(row => row.model === change.model && row.effort === change.effort);
            selections.push({ project, stage, ...change, direction: before < 0 || after < 0 ? 'unknown' : after > before ? 'down' : 'up' });
          }
          return { stage, current: current ? { model: current.model, effort: current.effort } : configuredStart,
            reason: !enabled ? 'disabled' as const : plan.reason === 'trial' ? (current === ladder[0] ? 'starting_point' as const : 'current' as const) : plan.reason,
            recent: enabled ? plan.windows[currentIndex] ?? passRate([]) : startingPoint, startingPoint,
            pendingTrial: history.evidence.pendingTrial, pendingTrialModel: history.pendingTrialModel,
            consecutivePasses: consecutiveModelPasses(history.evidence.recent, currentIndex),
            areas: [...history.areas].map(([area, verdicts]) => ({ area, evidence: passRate(verdicts) })),
            rungs: [...rungs, ...history.otherSettings.map(({ model, effort, verdicts }) =>
              ({ model, effort, inLadder: false, evidence: passRate(verdicts) }))],
            jobs: history.jobs, pending: history.pending, fixes: history.fixes, redos: history.redos,
            acceptedJobs: history.acceptedJobs, elapsedMs: history.elapsedMs, costUsd: history.cost, pricedJobs: history.pricedJobs };
        });
        return { project, stages, reviewChecks: evidence.reviewChecks() };
      });
      return { enabled, passesBeforeTrial: MODEL_SELECTION.passesBeforeTrial, recentWindow: MODEL_SELECTION.window, ladder, excluded, projects, catalog: { version: version?.version ?? null,
        fetchedAt: version?.fetchedAt ?? null, ...status },
        ...(input.history && { history: { selections: selections.sort((a, b) => a.at.localeCompare(b.at)), catalog: catalogChanges(versions) } }) };
    });
  } finally { store.close(); }
}
