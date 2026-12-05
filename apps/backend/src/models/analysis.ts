import { requestStageSchema } from '@alpacawork/contract';
import type { AnalysisModelsInput, AnalysisModelsView } from '@alpacawork/contract/analysis';
import { PROBLEM_CODE, Problem } from '@alpacawork/core';
import { ControlStore } from '@alpacawork/db';
import { readAgentsSettings } from '../agents-settings.js';
import { catalogChanges, catalogVersions, checkCatalog, latestCatalog } from './catalog.js';
import { ModelEvidence } from './evidence.js';
import { modelCandidates, modelLadder } from './ladder.js';
import { modelProject, modelProjectIds, modelProjects } from './project.js';
import { chooseModelRung, nextModelTrial, passRate, type Verdict } from './selection.js';

const result = (verdicts: readonly Verdict[] = []) => ({ ...passRate(verdicts), results: verdicts.length });
const identity = ({ model, effort }: { model: string; effort: string | null }) => ({ model, effort });

export function analysisModels(root: string, input: AnalysisModelsInput, readScope: string | null): AnalysisModelsView {
  const settings = readAgentsSettings(root);
  if (!settings.ok) throw settings.error;
  const config = settings.config, enabled = config.automaticModelSelection === true;
  const store = new ControlStore(root, { busyTimeoutMs: 1000 }, true);
  try {
    return store.read(db => {
      const summary = input.summary !== undefined;
      const requested = input.summary === 'all' ? undefined : input.summary;
      if (requested && readScope && !db.prepare(`SELECT 1 FROM tasks WHERE external_id=?
        AND id IN (SELECT value FROM json_each(?))`).get(requested, modelProjectIds(db, readScope)))
        throw new Problem(PROBLEM_CODE.forbidden, 'The project is outside this read scope');
      const scopedProject = requested ?? readScope;
      const projectIds = scopedProject === null ? modelProjects(db) : [modelProject(root, db, scopedProject)];
      const version = latestCatalog(db), versions = summary ? [] : catalogVersions(db);
      const candidates = modelCandidates(root, db, config);
      const status = checkCatalog(root, enabled, version, candidates.flatMap(row => row.id ? [row.id] : []));
      const { ladder, excluded, configuredStart } = modelLadder(config, candidates, version?.models ?? []);
      const startingModel = configuredStart && { ...identity(configuredStart), name: configuredStart.name };
      const evidenceLadder = !enabled && !ladder.length && configuredStart ? [configuredStart] : ladder;
      const open = ladder.map(() => true);
      const selections: NonNullable<AnalysisModelsView['history']>['selections'] = [];
      const projects = projectIds.map(project => {
        const evidence = new ModelEvidence(root, db, project);
        const stages = requestStageSchema.options.map(stage => {
          const history = summary ? undefined : evidence.history(stage, versions, input.history === true, evidenceLadder);
          const stageEvidence = history?.evidence ?? evidence.stage(stage, evidenceLadder);
          const plan = chooseModelRung(ladder, stage, stageEvidence, open, open);
          const current = enabled ? plan.current : evidenceLadder[0] ?? null;
          const at = current === null ? -1 : evidenceLadder.findIndex(rung => rung === current);
          const rungs = evidenceLadder.map((rung, index) => ({
            ...identity(rung), inLadder: ladder.length > 0, evidence: result(stageEvidence.verdicts[index]),
          }));
          const trial = enabled ? nextModelTrial(ladder, stage, at, stageEvidence) : null;
          for (const change of history?.changes ?? []) {
            const before = rungs.findIndex(row => row.model === change.before.model && row.effort === change.before.effort);
            const after = rungs.findIndex(row => row.model === change.model && row.effort === change.effort);
            selections.push({ project, stage, ...change, direction: before < 0 || after < 0 ? 'unknown' : after > before ? 'down' : 'up' });
          }
          const { evidence: _all, changes: _changes, otherSettings, cost, ...totals } = history ?? {};
          return {
            stage, current: current && identity(current),
            reason: !enabled ? 'disabled' as const : plan.reason === 'trial' ? (at === 0 ? 'starting_point' as const : 'current' as const) : plan.reason,
            recent: result(stageEvidence.verdicts[at]), startingPoint: result(stageEvidence.verdicts[0]),
            nextTrial: trial?.kind === 'next' ? { ...trial, candidate: identity(trial.candidate) } :
              trial?.kind === 'pending' ? { ...trial, candidate: trial.candidate ? identity(trial.candidate) : null } : trial,
            areas: [...evidence.areas(stageEvidence.windows[at] ?? [])].map(([area, verdicts]) => ({ area, evidence: result(verdicts) })),
            rungs: [...rungs, ...(otherSettings ?? []).map(({ model, effort, verdicts }) =>
              ({ model, effort, inLadder: false, evidence: result(verdicts) }))],
            ...totals, ...(cost === undefined ? {} : { costUsd: cost }),
          };
        });
        return { project, stages, ...(!summary && { reviewChecks: evidence.reviewChecks() }) };
      });
      return { enabled, startingModel, ladder, projects, ...(!summary && { excluded, catalog: {
        version: version?.version ?? null, fetchedAt: version?.fetchedAt ?? null, ...status,
      }, ...(input.history && { history: { selections: selections.sort((a, b) => a.at.localeCompare(b.at)), catalog: catalogChanges(versions) } }) }) };
    });
  } finally { store.close(); }
}
