import { isDeepStrictEqual } from 'node:util';
import { InvalidAgentSelection, SelectionRequired, compileAgentSetting, completeAiStack, coordinatorStartValues, effectiveAgentValues, resolveAgentSelection, selectionOffer,
  type AiRow, type AiStackPrefix, type Selection } from '@alpacawork/contract';
import { type AgentsSettings } from './agents-settings.js';

export type AiPrefixRow = Exclude<AiStackPrefix[number], 'stop'>;
type ResolveOptions = { rows: readonly AiPrefixRow[]; coordinator?: boolean };

/** The matrix supplies the row and model defaults. The launch profile supplies valid values and any remaining defaults. */
export function resolveAiRow(config: AgentsSettings, row: AiPrefixRow, options: ResolveOptions): AiRow {
  const setting = Object.hasOwn(config.agents, row.agent) ? config.agents[row.agent] : undefined;
  if (!setting) throw new InvalidAiRow(`Agent ${row.agent} is not configured`);
  const compiled = compileAgentSetting(row.agent, setting);
  const offer = selectionOffer(compiled);
  const initial: Selection = options.coordinator ? coordinatorStartValues(offer) : {};
  const modelChoice = offer.choices.find(choice => choice.key === 'model');
  const agentRows = options.rows.filter(candidate => {
    if (candidate.agent !== row.agent) return false;
    try {
      resolveAgentSelection(compiled, candidate.values ?? {});
      return true;
    } catch (error) {
      if (!(error instanceof InvalidAgentSelection || error instanceof SelectionRequired)) throw error;
      return false;
    }
  });
  const implicit = agentRows.find(candidate => candidate.values?.model !== undefined)?.values?.model;
  const defaultModel = implicit !== undefined ? implicit : modelChoice?.initial;
  const model = row.values?.model !== undefined ? row.values.model : defaultModel;
  const sameModel = agentRows.filter(candidate => (candidate.values?.model === undefined ? defaultModel : candidate.values.model) === model);
  const inherited: Selection = Object.assign({}, ...sameModel.reverse().map(candidate => candidate.values));
  const modelValue: Selection = model === undefined ? {} : { model };
  const initialForModel = initial.model === model ? initial : modelValue;
  const values = { ...initialForModel, ...inherited, ...row.values };
  return { agent: row.agent, values: resolveAgentSelection(compiled, values).values };
}

/** Expected at a selection boundary when the profile named by a stored row no longer exists. */
export class InvalidAiRow extends Error {}

export function completeRootRows(config: AgentsSettings, explicit: readonly AiPrefixRow[], first?: string) {
  return completeAiStack(explicit, Object.entries(config.agents), agent => ({ agent }), first);
}

type AiLaunchIdentity = { agent: string; effective: Selection };

export function aiLaunchIdentity(config: AgentsSettings, row: AiRow): AiLaunchIdentity {
  const setting = Object.hasOwn(config.agents, row.agent) ? config.agents[row.agent] : undefined;
  return { agent: row.agent, effective: effectiveAgentValues(setting ?? {}, row.values) };
}

export function sameAiLaunch(left: AiLaunchIdentity, right: AiLaunchIdentity): boolean {
  return left.agent === right.agent && isDeepStrictEqual(left.effective, right.effective);
}
