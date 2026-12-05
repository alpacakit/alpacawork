import type { DatabaseSync } from 'node:sqlite';
import type { AiRow, ModelSelection, RequestStage } from '@alpacawork/contract';
import { PROBLEM_CODE, Problem, faultReason } from '@alpacawork/core';
import type { AgentsSettings } from '../agents-settings.js';
import { aiHolds, heldAi, startableAis } from '../runs/ai-holds.js';
import { checkCatalog, latestCatalog } from './catalog.js';
import { ModelEvidence } from './evidence.js';
import { modelCandidates, modelLadder } from './ladder.js';
import { modelProject } from './project.js';
import { chooseModelRung, passRate } from './selection.js';

export function requestModelStage(stage: RequestStage | undefined, mode: 'new' | 'continue', automatic: boolean) {
  if (mode === 'new' ? automatic && stage === undefined : stage !== undefined) {
    const message = mode === 'new' ? 'Choose --stage for a new conversation without a named AI' :
      '--stage describes work in a new conversation';
    throw new Problem(PROBLEM_CODE.invalidInput, message, undefined,
      { reason: { kind: mode === 'new' ? 'request_stage_required' : 'request_stage_requires_new_conversation' },
        issues: [{ path: 'stage', code: mode === 'new' ? 'required' : 'incompatible', message }] });
  }
  return stage;
}

export function selectRequestModel(root: string, db: DatabaseSync, config: AgentsSettings, task: string, stage: RequestStage,
  role: 'owner' | 'worker', path: string): { rows: AiRow[]; selection: ModelSelection } {
  let catalogVersion: number | null = null;
  const empty = (reason: 'disabled' | 'no_ladder' | 'error') =>
    ({ rows: [], selection: { model: null, effort: null, reason, evidence: passRate([]), catalogVersion } });
  if (config.automaticModelSelection !== true) return empty('disabled');
  try {
    const version = latestCatalog(db);
    catalogVersion = version?.version ?? null;
    const candidates = modelCandidates(root, db, config);
    checkCatalog(root, true, version, candidates.flatMap(row => row.id ? [row.id] : []));
    if (!version) return empty('no_ladder');
    const { ladder } = modelLadder(config, candidates, version.models);
    if (!ladder.length) return empty('no_ladder');
    const evidence = new ModelEvidence(root, db, modelProject(root, db, task)).stage(stage, ladder);
    const available = new Set([...startableAis(config, { role, launch: { path } },
      ladder.map((row, attempt) => ({ row, attempt })))].map(candidate => candidate.attempt));
    const holds = aiHolds(db, Date.now());
    const plan = chooseModelRung(ladder, stage, evidence,
      ladder.map((_, index) => available.has(index)), ladder.map(row => !heldAi(holds, row)));
    const first = plan.rows[0];
    return {
      rows: plan.rows,
      selection: { model: first?.model ?? null, effort: first?.effort ?? null, reason: plan.reason,
        evidence: plan.evidence, catalogVersion },
    };
  } catch (error) {
    console.warn('Could not read model selection records for the request', faultReason(error));
    return empty('error');
  }
}
