import { z } from 'zod';
import { selectedValueSchema } from '@alpacawork/core/selection';
/** Admission's selection policy, also used by future browser controls. No configuration or I/O. */
import { followsModelList, selectionSchema, type Selection, type CompiledAgentSetting, type WrittenAgentSetting, type ModelSetting } from './agent-settings.js';

import { defaultParamKeys } from './agent-adapters.js';

export const agentChoiceSchema = z.object({
  key: z.string().min(1), candidates: z.array(z.string().nullable()), initial: z.string().nullable(),
  required: z.boolean(), active: z.boolean(),
}).strict();
export const launchChoicesSchema = z.array(agentChoiceSchema);
export type AgentChoice = z.infer<typeof agentChoiceSchema>;
export { selectionProblemSchema, selectionRequiredReasonSchema } from '@alpacawork/core/selection';
import type { SelectionProblem } from '@alpacawork/core/selection';
export type { SelectionProblem } from '@alpacawork/core/selection';
export class SelectionRequired extends Error {
  readonly code = 'selection_required';
  constructor(readonly problems: SelectionProblem[]) { super('Previous selections require a new choice'); }
}
const invalidValueReason = (value: unknown) => value === null ? 'null_required' : 'invalid_value';

export class InvalidAgentSelection extends Error {
  readonly code = 'invalid_selection';
  constructor(readonly key: string, readonly value: unknown, readonly candidates: (string | null)[],
    message = 'Invalid explicit selection', readonly reason: Extract<SelectionProblem, { recovery: 'select_value' }>['reason'] = invalidValueReason(value)) {
    super(`${message}: ${key}`);
  }
}
export class AgentUnavailable extends Error {
  readonly code = 'agent_unavailable';
  constructor() { super('Disabled agent cannot accept a new launch'); }
}
export const selectionOfferSchema = z.strictObject({
  model: agentChoiceSchema.optional(),
  models: z.record(z.string(), launchChoicesSchema),
  params: z.array(z.string()),
});
export type SelectionOffer = z.infer<typeof selectionOfferSchema>;
const normalizeCandidate = (value: string | null) => value === '-' ? null : value;
const modelKey = (model: string | null) => model ?? '-';

function acceptsChoiceValue(choice: AgentChoice | undefined, value: string | null): boolean {
  return !!choice && (!choice.required || value !== null) &&
    selectedValueSchema.safeParse(value).success && choice.candidates.includes(value);
}

function unavailableChoice(choices: AgentChoice[]): AgentChoice | undefined {
  return choices.find(choice => !acceptsChoiceValue(choice, choice.initial));
}

function choice(key: string, values: (string | null)[], recommended: string | null, required: boolean,
  edited: ModelSetting, active: boolean, omission = true): AgentChoice {
  const unblocked = values.map(normalizeCandidate).filter(value => !edited.off?.includes(value ?? '-'));
  const candidates = [...new Set(unblocked)].filter(value => omission || value !== null);
  const option: AgentChoice = { key, candidates, initial: null, required, active };
  option.candidates = !unblocked.length && !required ? [null] : candidates.filter(value => acceptsChoiceValue(option, value));
  const written = edited[key];
  const preferred = typeof written === 'string' ? written : null;
  option.initial = (typeof written === 'string' || written === null) && acceptsChoiceValue(option, preferred) ? preferred
    : acceptsChoiceValue(option, recommended) ? recommended : option.candidates[0] ?? null;
  return option;
}

export function selectionOffer(compiled: CompiledAgentSetting): SelectionOffer {
  const { adapter, setting, references, modelList } = compiled;
  const params = followsModelList(adapter, setting) ? undefined : setting.params ?? {};
  const keys = [...new Set([...defaultParamKeys(adapter), ...Object.keys(params ?? {})])];
  const activeKeys = keys.filter(key => key !== 'model' && references.all.has(key));
  const listed = modelList?.models.filter(model => setting.models?.[model.id]?.use !== false) ?? [];
  const modelValues = params ? (params.model?.map(normalizeCandidate) ?? []) : listed.map(model => normalizeCandidate(model.id));
  if (params && modelValues.length === 0 && !references.required.has('model')) modelValues.push(null);
  const recommendedModel = setting.initialModel !== undefined ? normalizeCandidate(setting.initialModel)
    : (params ? modelValues[0] : modelList?.recommendedModel) ?? modelValues[0] ?? null;
  const hasModel = references.all.has('model') && keys.includes('model');
  const models = Object.fromEntries((hasModel ? modelValues : [null]).map(modelId => {
    const entry = listed.find(entry => entry.id === (hasModel ? modelId : recommendedModel)) ?? (!hasModel ? listed[0] : undefined);
    const key = modelKey(hasModel ? modelId : entry?.id ?? null);
    const edited: ModelSetting = setting.models && Object.hasOwn(setting.models, key) ? setting.models[key]! : {};
    const hidden = setting.without && Object.hasOwn(setting.without, key) ? setting.without[key]! : [];
    const choices = activeKeys.map(key => {
      const required = references.required.has(key);
      if (params) {
        const values = params[key] ?? [];
        return choice(key, values, normalizeCandidate(values[0] ?? null), required, edited, !hidden.includes(key));
      }
      const option = entry?.options[key];
      const values = option?.values ?? [];
      // fast is attached only when a person chooses it; a list recommendation never selects it.
      const recommended = key === 'fast' ? null : normalizeCandidate(option?.recommended ?? null);
      // A listed option offers omission when its source recommends omitting it (always for fast).
      const omission = key === 'fast' || option?.recommended == null;
      return choice(key, omission ? [null, ...values] : values, recommended,
        required, edited, !!option || required, omission);
    });
    return [modelKey(modelId), choices];
  }));
  // Keep option rows in settings so an excluded required value can be restored.
  const required = !params || references.required.has('model');
  const model: AgentChoice | undefined = hasModel ? {
    key: 'model', candidates: modelValues, initial: null, required, active: true,
  } : undefined;
  if (model) {
    model.candidates = modelValues.filter(value => acceptsChoiceValue(model, value) &&
      !unavailableChoice(models[modelKey(value)]!));
    model.initial = acceptsChoiceValue(model, recommendedModel) ? recommendedModel : model.candidates[0] ?? null;
  }
  return { ...(model && { model }), models, params: keys };
}
export function offeredChoices(offer: SelectionOffer, model = offer.model?.initial ?? null): AgentChoice[] {
  const key = modelKey(model);
  const options = Object.hasOwn(offer.models, key) ? offer.models[key]! : [];
  return offer.model ? [offer.model, ...options] : options;
}

/** Keep explicitly edited options still offered when the user switches models. */
export function editOfferedSelection(offer: SelectionOffer, before: Selection, update: Selection): Selection {
  const next = { ...before, ...update };
  if (!Object.hasOwn(update, 'model') || update.model === (Object.hasOwn(before, 'model') ? before.model : offer.model?.initial)) return next;
  return Object.fromEntries(offeredChoices(offer, update.model).filter(choice => choice.active &&
    Object.hasOwn(next, choice.key) && choice.candidates.includes(next[choice.key]!)).map(choice => [choice.key, next[choice.key]!]));
}

/** Materialize the offered models and options as one manual profile. */
export function duplicateListedAgent(compiled: CompiledAgentSetting): WrittenAgentSetting {
  const offer = selectionOffer(compiled);
  const modelsInUse = offer.model?.candidates.filter((value): value is string => value !== null) ?? [];
  const choicesByModel = (offer.model?.candidates ?? [null]).map(id => [modelKey(id), offer.models[modelKey(id)]!] as const);
  const union = new Map<string, Set<string>>();
  for (const key of offer.params) if (key !== 'model') union.set(key, new Set());
  for (const [, choices] of choicesByModel) for (const selected of choices) {
    if (selected.active) for (const value of selected.candidates) union.get(selected.key)!.add(value ?? '-');
  }
  const params = { model: modelsInUse, ...Object.fromEntries([...union].map(([key, values]) =>
    [key, [...values].sort((a, b) => Number(b === '-') - Number(a === '-'))])) };
  const without = Object.fromEntries(choicesByModel.flatMap(([model, choices]) => {
    const keys = choices.filter(selected => !selected.active).map(selected => selected.key);
    return model !== '-' && keys.length ? [[model, keys]] : [];
  }));
  const models = Object.fromEntries(choicesByModel.map(([model, choices]) => {
    const active = choices.filter(selected => selected.active);
    const off = [...new Set(active.flatMap(selected => [...union.get(selected.key)!].filter(value =>
      !selected.candidates.includes(normalizeCandidate(value)))))];
    return [model, { ...Object.fromEntries(active.map(selected => [selected.key, selected.initial])),
      ...(off.length && { off }) }];
  }));
  const { context } = compiled.setting;
  const copiedContext = context && Object.fromEntries(Object.entries(context).filter(([key]) => key === '-' || modelsInUse.includes(key)));
  return { ...structuredClone(compiled.setting), adapter: compiled.adapter, params, without, models,
    initialModel: offer.model?.initial ?? undefined, context: copiedContext };
}
/** What the coordinator takes from the Default order: its AIs and models, not the effort chosen there for tasks. */
export function sharedWithCoordinator({ effort: _, ...values }: Selection): Selection {
  return values;
}

/** The coordinator starts on the agent's initial values, with low effort where the first model supports it. */
export function coordinatorStartValues(offer: SelectionOffer, explicit: Selection = {}): Selection {
  const { values, choices } = resolveOfferedSelection(offer, explicit);
  const effort = choices.find(choice => choice.key === 'effort');
  return effort?.active && effort.candidates.includes('low') ? { ...values, effort: 'low' } : values;
}
type OrderRow = { agent: string; values?: Selection };
/**
 * The values a row of a model order starts on, before the agent's remaining initial values. A choice it does not name
 * comes from the order's first row of the same agent and model that names it; for the coordinator, an effort no row
 * names is low. Launches and the settings screen both read rows through this.
 */
export function orderRowValues(offer: SelectionOffer, row: OrderRow, order: readonly OrderRow[], coordinator = false): Selection {
  const offered = order.filter(candidate => {
    if (candidate.agent !== row.agent) return false;
    try {
      resolveOfferedSelection(offer, candidate.values);
      return true;
    } catch (error) {
      if (!(error instanceof InvalidAgentSelection || error instanceof SelectionRequired)) throw error;
      return false;
    }
  });
  const implicit = offered.find(candidate => candidate.values?.model !== undefined)?.values?.model;
  const defaultModel = implicit !== undefined ? implicit : offer.model?.initial;
  const model = row.values?.model !== undefined ? row.values.model : defaultModel;
  const sameModel = offered.filter(candidate => (candidate.values?.model === undefined ? defaultModel : candidate.values.model) === model);
  const inherited: Selection = Object.assign({}, ...sameModel.reverse().map(candidate => candidate.values));
  const chosen: Selection = { ...(model !== undefined && { model }), ...inherited, ...row.values };
  if (!coordinator) return chosen;
  try { return { ...coordinatorStartValues(offer, chosen), ...chosen }; }
  catch (error) {
    // A row that cannot launch stays as it is, for the check of its values to refuse.
    if (!(error instanceof InvalidAgentSelection || error instanceof SelectionRequired)) throw error;
    return chosen;
  }
}
export type ResolvedAgentSelection = {
  /** Preserve latent values even when without makes them inactive. */
  values: Selection;
  /** Only these effective values go into the options resolver. */
  effective: Selection;
  choices: AgentChoice[];
};

/** Project selected values without revalidating candidates or filling in defaults for a saved Run. */
export function effectiveAgentValues(offer: SelectionOffer, values: Selection): Selection {
  const inactive = new Set(offeredChoices(offer, values.model).filter(choice => !choice.active).map(choice => choice.key));
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, inactive.has(key) ? null : value]));
}

/** The offer used by admission after checking that this profile can accept a launch. */
export function requestSelectionOffer(compiled: CompiledAgentSetting): SelectionOffer {
  if (compiled.setting.enabled === false) throw new AgentUnavailable();
  return selectionOffer(compiled);
}

/** The public configuration lists profiles with a usable initial selection. */
export function selectableAgentOffer(compiled: CompiledAgentSetting): SelectionOffer | undefined {
  if (compiled.setting.enabled === false) return undefined;
  const offer = selectionOffer(compiled);
  return unavailableChoice(offeredChoices(offer)) ? undefined : offer;
}

/** Explicit commands → conversation's previous values → defaults for newly introduced keys.
 * A removed/unused old key requires a new conversation; never silently discard it.
 */
export function resolveAgentSelection(compiled: CompiledAgentSetting, explicit: Selection = {}, previous: Selection = {}): ResolvedAgentSelection {
  return resolveOfferedSelection(requestSelectionOffer(compiled), explicit, previous);
}
/** The same rule on an offer alone (an enabled agent's, as the screen receives it). */
export function resolveOfferedSelection(offer: SelectionOffer, explicit: Selection = {}, previous: Selection = {}): ResolvedAgentSelection {
  const parsed = selectionSchema.safeParse(explicit);
  if (!parsed.success) {
    const problem = parsed.error.issues[0]!;
    const key = String(problem.path[0] ?? '');
    throw new InvalidAgentSelection(key, Object.hasOwn(explicit, key) ? explicit[key] : undefined, [], problem.message);
  }
  const model = Object.hasOwn(explicit, 'model') ? explicit.model!
    : Object.hasOwn(previous, 'model') ? previous.model! : offer.model?.initial ?? null;
  if (offer.model && !offer.model.candidates.length)
    throw new InvalidAgentSelection('model', model, [], 'No model is available', 'no_models');
  if (Object.hasOwn(explicit, 'model') && !acceptsChoiceValue(offer.model, model))
    throw new InvalidAgentSelection('model', model, offer.model?.candidates ?? []);
  if (offer.model && !acceptsChoiceValue(offer.model, model))
    throw new SelectionRequired([{ key: 'model', previous: model, candidates: offer.model.candidates,
      reason: invalidValueReason(model), recovery: 'select_value' }]);
  const choices = offeredChoices(offer, model);
  const byKey = new Map(choices.map(choice => [choice.key, choice]));
  for (const [key, value] of Object.entries(explicit)) {
    const selected = byKey.get(key);
    if (!acceptsChoiceValue(selected, value)) throw new InvalidAgentSelection(key, value, selected?.candidates ?? []);
  }
  const sameModel = (previous.model ?? null) === model;
  const problems: SelectionProblem[] = [];
  for (const [key, value] of Object.entries(previous)) {
    if (Object.hasOwn(explicit, key)) continue;
    const selected = byKey.get(key);
    if (!selected) problems.push({ key, previous: value, candidates: [],
      reason: offer.params.includes(key) ? 'unused' : 'removed', recovery: 'new_conversation' });
    else if (sameModel && !acceptsChoiceValue(selected, value)) problems.push({ key, previous: value, candidates: selected.candidates,
      reason: invalidValueReason(value), recovery: 'select_value' });
  }
  if (problems.length) throw new SelectionRequired(problems);
  const values: Selection = Object.fromEntries(choices.map(selected => {
    const { key } = selected;
    const value = key === 'model' ? model : Object.hasOwn(explicit, key) ? explicit[key]!
      : sameModel && Object.hasOwn(previous, key) ? previous[key]! : selected.initial;
    if (!acceptsChoiceValue(selected, value)) {
      if (selected.required) throw new InvalidAgentSelection(key, value, selected.candidates, 'Required option is unavailable', 'required_option');
      throw new InvalidAgentSelection(key, value, selected.candidates, 'No selectable value is available');
    }
    return [key, value];
  }));
  return { values, effective: effectiveAgentValues(offer, values), choices };
}
