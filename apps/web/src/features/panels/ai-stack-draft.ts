import { completeAiStack, type AiStackPrefix } from '@alpacawork/contract';
import { InvalidAgentSelection, coordinatorStartValues, editOfferedSelection, offeredChoices, orderRowValues, resolveOfferedSelection, sharedWithCoordinator, type SelectionOffer } from '@alpacawork/contract/agent-selection';
import { agentOffer, type AgentDraft } from './agent-settings-draft';

/**
 * One row of the AI stack as the settings edit it: an agent and the value of each of its choices (null is "none", a
 * written `-`). `id` keeps a row's identity while rows move. The first row is where owners and members start; each
 * next row takes over when the one above is unavailable. `given`: what its order gives it for the choices it does not
 * name, shown and never saved.
 */
export type StackRowDraft = { id: string; agent: string; values: Record<string, string | null>; automatic?: true; given?: Record<string, string | null> };
/**
 * Why a row cannot be saved as it is: its agent is not in the settings (`missing`), or one
 * of its values is not among the agent's choices (`value`, with the row's key and the value).
 */
export type StackIssue = { rowId: string; kind: 'missing' } | { rowId: string; kind: 'value'; key: string; value: string | null };

let sequence = 0;
const nextId = () => `stack-${sequence++}`;

type Values = Record<string, string | null>;
const sameValues = (a: Values | null, b: Values) => !!a && Object.keys(a).length === Object.keys(b).length
  && Object.entries(a).every(([key, value]) => Object.hasOwn(b, key) && b[key] === value);

/**
 * Saved rows carry no identity, so a reread takes each from the rows shown before: first an unchanged row still in its
 * place, then an unchanged one that moved (repeated rows in their order), then whatever row stood in its place.
 */
export function readStack(rows: Readonly<AiStackPrefix> | undefined, previous: readonly StackRowDraft[] = []): StackRowDraft[] {
  const before = savedStackRows(previous);
  const read = (rows ?? []).filter(row => row !== 'stop');
  const taken = new Set<StackRowDraft>(), found: (StackRowDraft | undefined)[] = [];
  const match = (candidate: (index: number) => StackRowDraft | undefined) => read.forEach((_, index) => {
    if (found[index]) return;
    const was = candidate(index);
    if (!was || taken.has(was)) return;
    found[index] = was;
    taken.add(was);
  });
  const unchanged = (was: StackRowDraft | undefined, index: number) =>
    !!was && was.agent === read[index]!.agent && sameValues(was.values, read[index]!.values ?? {});
  match(index => unchanged(before[index], index) ? before[index] : undefined);
  match(index => before.find(was => !taken.has(was) && unchanged(was, index)));
  match(index => before[index]);
  return read.map((row, index) => ({ id: found[index]?.id ?? nextId(), agent: row.agent, values: { ...row.values } }));
}

/**
 * A row's values as it is saved and checked: the values of what its agent has to choose now. A row being edited keeps
 * every value it holds (a choice its agent's options stop naming while they are edited comes back with its value);
 * only what is saved leaves out a value whose choice is gone. Its agent's settings unread: the row as it is.
 */
function savedValues(agents: readonly AgentDraft[], row: StackRowDraft): Values {
  const agent = agents.find(each => each.name === row.agent), offer = agent?.enabled !== false && agent ? agentOffer(agent) : null;
  if (!offer) return { ...row.values };
  const keys = new Set(offeredChoices(offer, row.values.model).map(choice => choice.key));
  return Object.fromEntries(Object.entries(row.values).filter(([key]) => keys.has(key)));
}
/** What a row runs on as far as its order says: the values it names over those the order gives it. */
export const rowValues = (row: StackRowDraft): Values => ({ ...row.given, ...row.values });
/** Only explicit rows are written to the model matrix. */
export const savedStackRows = (rows: readonly StackRowDraft[]): StackRowDraft[] => rows.filter(row => !row.automatic);
export const writeStack = (rows: readonly StackRowDraft[], agents: readonly AgentDraft[], fixed = false): AiStackPrefix => [
  ...savedStackRows(rows).map(row => ({ agent: row.agent, values: savedValues(agents, row) })),
  ...(fixed ? ['stop' as const] : []),
];
/** The contract's refusal of a value, or nothing: the one check serve makes of a row's values. */
const refuses = (offer: SelectionOffer, values: Readonly<Values>): boolean => {
  try { resolveOfferedSelection(offer, values); return false; }
  catch (error) { if (error instanceof InvalidAgentSelection) return true; throw error; }
};
/** The row's values the contract refuses (a value its agent no longer offers, or a row it no longer has), by key. */
const refusedKeys = (offer: SelectionOffer, values: Readonly<Values>): string[] => {
  const model: Values = Object.hasOwn(values, 'model') ? { model: values.model! } : {};
  const validModel = refuses(offer, model) ? {} : model;
  return Object.entries(values).filter(([key, value]) => refuses(offer, { ...validModel, [key]: value })).map(([key]) => key);
};

/**
 * One choice a row shows: those its model uses that have something to choose, and any whose value the contract refuses
 * (to be chosen again, even one the model leaves out). `value`: the row's, else the choice's first.
 */
export type RowChoice = { key: string; candidates: (string | null)[]; value: string | null; refused: boolean };
export function rowChoices(agent: AgentDraft, values: Readonly<Values>): RowChoice[] {
  const offer = agentOffer(agent);
  if (!offer) return [];
  const refused = new Set(refusedKeys(offer, values));
  const model = offer.model;
  const chosen = refused.has('model') || !model ? null : Object.hasOwn(values, 'model') ? values.model! : model.initial;
  return offeredChoices(offer, chosen)
    .filter(choice => refused.has(choice.key) || choice.active && choice.candidates.some(value => value !== null))
    .map(choice => ({ key: choice.key, candidates: choice.candidates, refused: refused.has(choice.key),
      value: Object.hasOwn(values, choice.key) ? values[choice.key]! : choice.initial }));
}
/** Where a new row of `agent`, or a row switched to it, starts: every value the contract starts a launch of it on. */
export function startValues(agent: AgentDraft): Values {
  const offer = agentOffer(agent);
  try { return offer ? resolveOfferedSelection(offer).values : {}; }
  catch (error) { if (error instanceof InvalidAgentSelection) return {}; throw error; }
}
/** Keep the row's other choices while the chosen model still offers them. */
export function withRowValue(row: StackRowDraft, key: string, value: string | null, agent?: AgentDraft): StackRowDraft {
  const offer = agent && agentOffer(agent);
  const update = { [key]: value };
  return { ...row, values: offer ? editOfferedSelection(offer, row.values, update) : { ...row.values, ...update } };
}
export const withRowAgent = (agent: AgentDraft, row: StackRowDraft,
  start: (agent: AgentDraft) => Values = startValues): StackRowDraft => ({ ...row, agent: agent.name, values: start(agent) });
/** Where the input's AI starts on `agent`: the contract's one rule (`coordinatorStartValues`), read from the agent's card. */
export function coordinatorStart(agent: AgentDraft): Values {
  const offer = agentOffer(agent);
  try { return offer ? coordinatorStartValues(offer) : {}; }
  catch (error) { if (error instanceof InvalidAgentSelection) return {}; throw error; }
}
/** The rows as written, without what was read from their order for showing them. */
export const writtenRows = (rows: readonly StackRowDraft[]): StackRowDraft[] => rows.map(({ given: _, ...row }) => row);
/** The rows of an order as a launch reads them, each with what the order gives it. */
export function withGiven(rows: readonly StackRowDraft[], agents: readonly AgentDraft[], coordinator: boolean): StackRowDraft[] {
  return writtenRows(rows).map(row => {
    const agent = agents.find(each => each.name === row.agent), offer = agent && agentOffer(agent);
    if (!offer) return row;
    const given = Object.entries(orderRowValues(offer, row, rows, coordinator)).filter(([key]) => !Object.hasOwn(row.values, key));
    return { ...row, given: Object.fromEntries(given) };
  });
}
/** The Default order as the input's AI takes it: the same AIs and models, from the input's own effort. */
export const sharedRows = (rows: readonly StackRowDraft[], agents: readonly AgentDraft[]): StackRowDraft[] =>
  withGiven(rows.map(row => ({ ...row, values: sharedWithCoordinator(row.values) })), agents, true);
/** A generated row follows the agent's defaults until the person edits the order or values of this stack. */
function fillStack(rows: readonly StackRowDraft[], agents: readonly AgentDraft[],
  start: (agent: AgentDraft) => Values, first?: string): StackRowDraft[] {
  const configured = savedStackRows(rows);
  const configuredIds = new Set(configured.map(row => row.id));
  const automatic = completeAiStack(configured, agents.map(agent => [agent.name, agent] as const), (name, agent): StackRowDraft => {
    let id = `stack-auto-${agent.id}`;
    while (configuredIds.has(id)) id += '-';
    configuredIds.add(id);
    return { id, agent: name, values: start(agent), automatic: true };
  }, first);
  return [...configured, ...automatic.filter(row => row.automatic)];
}

const disabledNames = (agents: readonly AgentDraft[]) => new Set(agents.filter(agent => agent.enabled === false).map(agent => agent.name));

/** Disabled profiles keep their saved rows in the draft, outside the active order. */
export function activeStackRows(rows: readonly StackRowDraft[], agents: readonly AgentDraft[]): StackRowDraft[] {
  const disabled = disabledNames(agents);
  return rows.filter(row => !disabled.has(row.agent));
}

export function syncAiStacks(stacks: { aiStack: StackRowDraft[]; coordinatorAiStack: StackRowDraft[] },
  agents: readonly AgentDraft[], fixed: { tasks: boolean; coordinator: boolean } = { tasks: false, coordinator: false }) {
  const aiStack = fixed.tasks ? savedStackRows(stacks.aiStack) : fillStack(stacks.aiStack, agents, startValues);
  const first = activeStackRows(aiStack, agents).find(row => agents.some(agent => agent.name === row.agent));
  return { aiStack, coordinatorAiStack: fixed.coordinator ? savedStackRows(stacks.coordinatorAiStack) : fillStack(stacks.coordinatorAiStack, agents, coordinatorStart, first?.agent) };
}

/** A direct edit pins the resulting active order and retains any disabled profiles' saved positions. */
export function pinStackOrder(rows: StackRowDraft[], before: StackRowDraft[], agents: readonly AgentDraft[]): StackRowDraft[] {
  const disabled = disabledNames(agents);
  const remaining = new Set(rows.map(row => row.id));
  const beforeActive = activeStackRows(before, agents).filter(row => remaining.has(row.id));
  // Pin the prefix needed to represent a reorder, or the edited row when its choices change.
  const changed = rows.map((row, index) => !row.automatic || beforeActive[index]?.id !== row.id
    || !sameValues(beforeActive[index]?.values ?? null, row.values) || beforeActive[index]?.agent !== row.agent).lastIndexOf(true);
  const addedLast = changed === rows.length - 1 && rows[changed] && !before.some(row => row.id === rows[changed]?.id);
  const chosen = addedLast ? [...savedStackRows(rows.slice(0, -1)), rows[changed]!] : rows.slice(0, changed + 1);
  const pinned = chosen.map(({ automatic: _automatic, ...row }) => row);
  const retained = new Set(pinned.map(row => row.id));
  let index = 0;
  const merged = before.flatMap(row => {
    if (disabled.has(row.agent)) return [row];
    return retained.has(row.id) ? [pinned[index++]!] : [];
  });
  return [...merged, ...pinned.slice(index)];
}

/** What a row launches with (the contract's effective values); null while the contract refuses the row. */
export function launched(agents: readonly AgentDraft[], row: StackRowDraft): Values | null {
  const agent = agents.find(each => each.name === row.agent), offer = agent && agentOffer(agent);
  const values = savedValues(agents, { ...row, values: rowValues(row) });
  if (!offer || refuses(offer, values)) return null;
  return resolveOfferedSelection(offer, values).effective;
}

/**
 * The row the list's add button adds: a copy of the last row, to edit from there, so adding never picks a model the person
 * did not choose (one kept for important work, say). Until changed it repeats the row above and is said to go unused.
 * With no row, the first enabled agent on `start`'s values (the list's own start).
 */
export function newStackRow(agents: readonly AgentDraft[], rows: readonly StackRowDraft[],
  start: (agent: AgentDraft) => Values = startValues): StackRowDraft | null {
  const last = rows.at(-1);
  if (last) return { id: nextId(), agent: last.agent, values: { ...last.values } };
  const first = agents.find(agent => agent.enabled !== false);
  return first ? { id: nextId(), agent: first.name, values: start(first) } : null;
}
/** The earlier row a row repeats: launched with the same values, it never runs, as the one above already stopped. */
export function repeatedRow(rows: readonly StackRowDraft[], index: number, agents: readonly AgentDraft[]): number | null {
  const row = rows[index]!, launch = launched(agents, row);
  if (!launch) return null;
  const found = rows.slice(0, index).findIndex(earlier => earlier.agent === row.agent && sameValues(launched(agents, earlier), launch));
  return found === -1 ? null : found;
}
/** The rows with the one at `from` standing at `to`. A place outside the list changes nothing. */
export function moveRow(rows: readonly StackRowDraft[], from: number, to: number): StackRowDraft[] {
  const next = [...rows];
  if (to < 0 || to >= rows.length) return next;
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** Explicit rows whose values the current agent settings do not offer. */
export function stackIssues(rows: readonly StackRowDraft[], agents: readonly AgentDraft[]): StackIssue[] {
  return savedStackRows(rows).flatMap((row): StackIssue[] => {
    const agent = agents.find(each => each.name === row.agent);
    if (!agent) return [{ rowId: row.id, kind: 'missing' }];
    if (agent.enabled === false) return [];
    const offer = agentOffer(agent), values = savedValues(agents, { ...row, values: rowValues(row) });
    return offer ? refusedKeys(offer, values).map(key => ({ rowId: row.id, kind: 'value' as const, key, value: values[key]! })) : [];
  });
}
