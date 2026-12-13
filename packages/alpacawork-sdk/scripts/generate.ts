/**
 * Writes `src/contract.generated.ts` from the server contract. Run:
 * `pnpm --filter @alpacakit/alpacawork-sdk generate`.
 * Every generated type and answer shape comes from either its own command registration or a named shared contract
 * schema; anything else stops generation.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { RETRY, PROBLEM_CODE } from '@alpacawork/core/codes';
import { AUTOMATION_HOOK_KEY_HEADER, AUTOMATION_HOOK_KEY_MAX, AUTOMATION_HOOK_PATH, AUTOMATION_HOOK_STATUS }
  from '@alpacawork/contract/automation-hook';
import {
  automationDeclarationNamedTypes, automationDeclarationTypeName, automationEventKindSchema,
  automationEventReferenceSchema, automationProgramErrorSchema,
} from '@alpacawork/contract/automation-program';
import { issueSchema } from '@alpacawork/contract/problem';
import { taskStateSchema } from '@alpacawork/contract/fields';
import { commandCatalog } from '@alpacawork/contract/commands';
import { INITIAL_RESTORE_ID, RECOVERY_PROTOCOL, RESTORE_HEADER } from '@alpacawork/contract/recovery';
import { schemaShape, schemaTypes, typeName } from '@alpacawork/contract/declaration-types';
import { automationCommands, automationResultTypes, type AutomationOperation } from './surface.ts';

type Projection = true | { [key: string]: Projection } | [Projection];
type Selection = { schema: z.ZodType; table: Projection };
type Source =
  | { kind: 'command'; operation: AutomationOperation; side: 'input' | 'output'; path: string }
  | { kind: 'shared'; name: string }
  | { kind: 'selection'; operation: AutomationOperation; side: 'output'; path: string; fields: string };
type Emission = { name: string; schema: z.ZodType; io: 'input' | 'output'; source: Source; shape: boolean };

const names = new Map<z.ZodType, string>();
const emissions: Emission[] = [];

function emit(name: string, schema: z.ZodType, source: Source,
  options: { io?: 'input' | 'output'; description?: string; shape?: boolean } = {}): z.ZodType {
  const target = options.description ? schema.describe(options.description) : schema;
  names.set(schema, name);
  names.set(target, name);
  emissions.push({ name, schema: target, io: options.io ?? 'output', source, shape: options.shape ?? true });
  return target;
}

const registry = new Map(automationDeclarationNamedTypes.map(entry => [entry.name, entry]));
function registered(name: string): z.ZodType {
  const entry = registry.get(name);
  if (!entry) throw new Error('Missing registered contract type: ' + name);
  return entry.schema;
}

const sharedSchemas: Record<string, z.ZodType> = {
  Json: registered('Json'),
  Issue: issueSchema,
  TaskState: taskStateSchema,
  TaskBaseState: registered('TaskBaseState'),
  TaskRunState: registered('TaskRunState'),
  AutomationEventKind: automationEventKindSchema,
  AutomationOrigin: registered('AutomationOrigin'),
  EventTask: registered('EventTask'),
  HumanMessageType: registered('HumanMessageType'),
  AiMessageType: registered('AiMessageType'),
  HumanMessageRole: registered('HumanMessageRole'),
  AiRole: registered('AiRole'),
  RunFailureReason: registered('RunFailureReason'),
  TaskRun: registered('TaskRun'),
  SignalSender: registered('SignalSender'),
  SignalItem: registered('SignalItem'),
  AutomationEventReference: automationEventReferenceSchema,
  AutomationRunError: automationProgramErrorSchema,
};

type Command = { schema: z.ZodType; output: z.ZodType; path: string; method: 'GET' | 'POST' | 'PUT' };
const commands = new Map(commandCatalog.commands.map(row => [row.id, row as unknown as Command]));
function command(operation: AutomationOperation): Command {
  const found = commands.get(automationCommands[operation] as never);
  if (!found) throw new Error('Missing contract command: ' + automationCommands[operation]);
  return found;
}

const object = (schema: z.ZodType) => schema as unknown as { shape: Record<string, any> };
const element = (schema: z.ZodType) => (schema as any).element as z.ZodType;
const unwrap = (schema: z.ZodType) => (schema as any).unwrap() as z.ZodType;
const isNullable = (schema: z.ZodType) => schema instanceof z.ZodNullable;

function at(operation: AutomationOperation, side: 'input' | 'output', ...path: string[]): z.ZodType {
  let current = side === 'input' ? command(operation).schema : command(operation).output;
  for (const step of path) {
    if (step === 'element') current = element(current);
    else if (step === 'unwrap') current = unwrap(current);
    else current = object(current).shape[step];
    if (!current) throw new Error('The registered ' + operation + ' ' + side + ' has no ' + path.join('.'));
  }
  return current;
}

const withDoc = (schema: z.ZodType, text: string) => {
  const described = schema.describe(text);
  const name = names.get(schema);
  if (name) names.set(described, name);
  return described;
};

/** Inputs are the shape after HTTP parsing (`z.output`); a `.default()` field may be left out by the caller. */
function pickInput(schema: z.ZodType, keys: readonly string[], docs: Record<string, string> = {}): z.ZodType {
  const source = object(schema).shape;
  for (const key of Object.keys(source)) {
    if (keys.includes(key)) continue;
    const field = source[key];
    if (!(field?.isOptional?.() || field instanceof z.ZodDefault)) {
      throw new Error('The SDK would omit a required input field: ' + key);
    }
  }
  const shape: Record<string, any> = {};
  for (const key of keys) {
    const field = source[key];
    if (!field) throw new Error('Missing input field: ' + key);
    const optional = field instanceof z.ZodDefault ? (field as any).unwrap().optional() : field;
    shape[key] = docs[key] ? withDoc(optional, docs[key]!) : optional;
  }
  return z.strictObject(shape as z.ZodRawShape);
}

const nullable = (selection: Selection): Selection => ({ schema: selection.schema.nullable(), table: selection.table });
const array = (selection: Selection): Selection => ({ schema: z.array(selection.schema), table: [selection.table] });
const nullableLike = (field: z.ZodType, selection: Selection): Selection =>
  isNullable(field) ? nullable(selection) : selection;

function select(source: z.ZodType, spec: Record<string, true | Selection>,
  docs: Record<string, string> = {}): Selection {
  const shape: Record<string, any> = {};
  const table: { [key: string]: Projection } = {};
  for (const [key, pick] of Object.entries(spec)) {
    const field = object(source).shape[key];
    if (!field) throw new Error('Missing output field: ' + key);
    if (pick === true) {
      shape[key] = docs[key] ? withDoc(field, docs[key]!) : field;
      table[key] = true;
    } else {
      shape[key] = pick.schema;
      table[key] = pick.table;
    }
  }
  return { schema: z.strictObject(shape as z.ZodRawShape), table };
}

const typeNameOf = (schema: z.core.$ZodType): string | undefined =>
  names.get(schema as z.ZodType) ?? automationDeclarationTypeName(schema);

function sameType(a: z.ZodType, b: z.ZodType, label: string): void {
  if (schemaTypes('Candidate', a, typeNameOf) !== schemaTypes('Candidate', b, typeNameOf)) {
    throw new Error('The registered ' + label + ' types differ; the SDK cannot share one public type.');
  }
}

function kindOf(schema: z.ZodType): string | undefined {
  const kind = object(schema).shape?.kind as any;
  if (typeof kind?.value === 'string') return kind.value;
  if (Array.isArray(kind?.def?.values) && kind.def.values.length === 1) return kind.def.values[0];
  const options = (schema as any).options as z.ZodType[] | undefined;
  for (const option of options ?? []) {
    const found = kindOf(option);
    if (found) return found;
  }
  return undefined;
}

// ---- shared contract schemas ----
const sharedDocs: Record<string, string> = {
  TaskState: 'Task state including `held` (a task\'s current state as recorded on a run).',
};
for (const [name, schema] of Object.entries(sharedSchemas)) {
  emit(name, schema, { kind: 'shared', name }, {
    shape: name !== 'Issue',
    ...(sharedDocs[name] ? { description: sharedDocs[name] } : {}),
  });
}

// Both run shapes carry the same state schema. The shared public type must match it; otherwise generation stops.
const runStateGet = at('runGet', 'output', 'run', 'state');
const runStateList = at('runList', 'output', 'runs', 'element', 'state');
sameType(runStateGet, runStateList, 'automation run state');
emit('AutomationRunState', runStateGet, { kind: 'command', operation: 'runGet', side: 'output', path: 'run.state' });
names.set(runStateList, 'AutomationRunState');

// ---- events (owning command: automation/run/get) ----
const eventSchema = at('runGet', 'output', 'event', 'unwrap');
const eventOptions = (eventSchema as any).options as z.ZodType[] | undefined;
if (!eventOptions) throw new Error('The registered run event is not a union');
for (const option of eventOptions) {
  const kind = kindOf(option);
  if (!kind) throw new Error('The registered run event has an option without a kind');
  emit(typeName(kind) + 'Event', option, { kind: 'command', operation: 'runGet', side: 'output', path: 'event' });
}
emit('AutomationEvent', eventSchema, { kind: 'command', operation: 'runGet', side: 'output', path: 'event' });

// ---- run and receipt shapes ----
emit('AutomationOperationCode', at('runGet', 'output', 'run', 'operations', 'element', 'code', 'unwrap'),
  { kind: 'command', operation: 'runGet', side: 'output', path: 'run.operations[].code' });
emit('AutomationRunOperation', at('runGet', 'output', 'run', 'operations', 'element'),
  { kind: 'command', operation: 'runGet', side: 'output', path: 'run.operations[]' });
emit('AutomationRun', at('runGet', 'output', 'run'),
  { kind: 'command', operation: 'runGet', side: 'output', path: 'run' },
  { description: 'One run of an automation (`automation run get`).' });
emit('AutomationRunSummary', at('runList', 'output', 'runs', 'element'),
  { kind: 'command', operation: 'runList', side: 'output', path: 'runs[]' },
  { description: 'One row of `automation run list`: a run without its report, operations and output.' });
emit('AutomationSignalResult', at('signal', 'output'),
  { kind: 'command', operation: 'signal', side: 'output', path: '' });
emit('AutomationRunListResult', at('runList', 'output'),
  { kind: 'command', operation: 'runList', side: 'output', path: '' });
emit('AutomationRunGetResult', at('runGet', 'output'),
  { kind: 'command', operation: 'runGet', side: 'output', path: '' });
emit('AutomationRunStopResult', at('runStop', 'output'),
  { kind: 'command', operation: 'runStop', side: 'output', path: '' });

// ---- trigger summaries: the same selection rule, each operation's own fields ----
const triggerDocs = {
  event: 'Trigger kind of the version.',
  where: 'The `config.on.where` the version declares, or null.',
};
const listLatestWhen = select(at('list', 'output', 'automations', 'element', 'latest', 'when'),
  { event: true, where: true }, triggerDocs);
const listLiveWhen = select(at('list', 'output', 'automations', 'element', 'live', 'unwrap', 'when'),
  { event: true, where: true }, triggerDocs);
const detailLatestWhen = select(at('get', 'output', 'automation', 'latest', 'facts', 'when'),
  { event: true, where: true }, triggerDocs);
const detailLiveWhen = select(at('get', 'output', 'automation', 'live', 'unwrap', 'facts', 'when'),
  { event: true, where: true }, triggerDocs);
const triggerCandidates = [listLatestWhen, listLiveWhen, detailLatestWhen, detailLiveWhen];
for (const candidate of triggerCandidates.slice(1)) sameType(triggerCandidates[0]!.schema, candidate.schema, 'trigger summary');
emit('AutomationTriggerSummary', triggerCandidates[0]!.schema,
  { kind: 'selection', operation: 'list', side: 'output', path: 'automations[].latest.when', fields: 'event, where (verified with list live and automation/get latest/live facts.when)' });
for (const candidate of triggerCandidates) names.set(candidate.schema, 'AutomationTriggerSummary');

// ---- limits: shared by the latest and live versions of automation/get ----
const detailLatestLimits = at('get', 'output', 'automation', 'latest', 'facts', 'limits');
const detailLiveLimits = at('get', 'output', 'automation', 'live', 'unwrap', 'facts', 'limits');
sameType(detailLatestLimits, detailLiveLimits, 'automation limits');
emit('AutomationLimits', detailLatestLimits,
  { kind: 'selection', operation: 'get', side: 'output', path: 'automation.latest.facts.limits', fields: '(verified with automation.live.facts.limits)' },
  { description: 'Execution limits of the saved version.' });
names.set(detailLiveLimits, 'AutomationLimits');

// ---- version summaries: latest and live must agree ----
const detailLatest = at('get', 'output', 'automation', 'latest');
const detailLive = at('get', 'output', 'automation', 'live');
const versionDocs = { digest: 'Digest of the saved version.', savedAt: 'When the version was saved.' };
const latestVersion = select(detailLatest, {
  digest: true,
  savedAt: true,
  facts: select(at('get', 'output', 'automation', 'latest', 'facts'), {
    when: detailLatestWhen,
    limits: { schema: detailLatestLimits, table: true },
  }),
}, versionDocs);
const liveVersion = select(at('get', 'output', 'automation', 'live', 'unwrap'), {
  digest: true,
  savedAt: true,
  facts: select(at('get', 'output', 'automation', 'live', 'unwrap', 'facts'), {
    when: detailLiveWhen,
    limits: { schema: detailLiveLimits, table: true },
  }),
}, versionDocs);
sameType(latestVersion.schema, liveVersion.schema, 'version summary');
emit('AutomationVersionSummary', latestVersion.schema,
  { kind: 'selection', operation: 'get', side: 'output', path: 'automation.latest', fields: 'digest, savedAt, facts.when, facts.limits (verified with automation.live)' });
names.set(liveVersion.schema, 'AutomationVersionSummary');

// ---- list entry: every summary and null wrapper from automation/list itself ----
const listEntrySchema = at('list', 'output', 'automations', 'element');
const listLatest = at('list', 'output', 'automations', 'element', 'latest');
const listLive = at('list', 'output', 'automations', 'element', 'live');
const listLastRun = at('list', 'output', 'automations', 'element', 'lastRun');
const listLastRunInner = unwrap(listLastRun);
const listLastRunSelection = select(listLastRunInner, {
  number: true, state: true, at: true, lastAt: true, httpStatus: true,
  tasks: array(select(element(object(listLastRunInner).shape.tasks), { id: true, title: true })),
});
emit('AutomationLastRun', listLastRunSelection.schema,
  { kind: 'selection', operation: 'list', side: 'output', path: 'automations[].lastRun', fields: 'number, state, at, lastAt, httpStatus, tasks[]' });
const listLatestSelection = select(listLatest, { when: listLatestWhen, timezone: true });
const listLiveSelection = select(unwrap(listLive), { when: listLiveWhen, timezone: true });
const listEntry = select(listEntrySchema, {
  id: true, project: true, name: true, enabled: true, disabledReason: true, awaitingEnable: true,
  everEnabled: true, nextAt: true,
  hook: select(object(listEntrySchema).shape.hook, { exists: true }),
  pendingSignal: nullableLike(object(listEntrySchema).shape.pendingSignal,
    select(unwrap(object(listEntrySchema).shape.pendingSignal), { count: true, firstAt: true, lastAt: true })),
  lastRun: nullableLike(listLastRun, listLastRunSelection),
  latest: listLatestSelection,
  live: nullableLike(listLive, listLiveSelection),
});
emit('AutomationListEntry', listEntry.schema,
  { kind: 'selection', operation: 'list', side: 'output', path: 'automations[]', fields: 'the public entry fields' });

// ---- detail automation: latest, live and lastRun from automation/get itself ----
const detailAutomation = at('get', 'output', 'automation');
const detailLastRun = at('get', 'output', 'automation', 'lastRun');
const detailLastRunInner = unwrap(detailLastRun);
const detailLastRunSelection = select(detailLastRunInner, {
  number: true, state: true, at: true, lastAt: true, httpStatus: true,
  tasks: array(select(element(object(detailLastRunInner).shape.tasks), { id: true, title: true })),
  event: true,
});
const automationView = select(detailAutomation, {
  id: true, project: true, name: true, enabled: true, disabledReason: true, awaitingEnable: true,
  everEnabled: true, nextAt: true,
  hook: select(object(detailAutomation).shape.hook, { exists: true }),
  pendingSignal: nullableLike(object(detailAutomation).shape.pendingSignal,
    select(unwrap(object(detailAutomation).shape.pendingSignal), { count: true, firstAt: true, lastAt: true })),
  lastRun: nullableLike(detailLastRun, detailLastRunSelection),
  latest: latestVersion,
  live: nullableLike(detailLive, liveVersion),
});
emit('Automation', automationView.schema,
  { kind: 'selection', operation: 'get', side: 'output', path: 'automation', fields: 'the public automation fields' });

// ---- inputs (each operation's own command input) ----
emit('AutomationListInput', pickInput(at('list', 'input'), ['under'], {
  under: 'Project ID (for example, P1). Omit to list every automation.',
}), { kind: 'command', operation: 'list', side: 'input', path: '' });
emit('AutomationGetInput', pickInput(at('get', 'input'), ['automation'], {
  automation: 'Automation ID (for example, A1).',
}), { kind: 'command', operation: 'get', side: 'input', path: '' });
emit('AutomationSignalInput', pickInput(at('signal', 'input'), ['automation', 'data', 'key'], {
  automation: 'Automation ID (for example, A1).',
  data: 'JSON reference data (up to 64 KiB, depth 8). Arrives as `event.items[].data`.',
  key: 'Retry key for this occurrence (1 to 512 characters). Arrives as `event.items[].key`.',
}), { kind: 'command', operation: 'signal', side: 'input', path: '' });
emit('AutomationRunListInput', pickInput(at('runList', 'input'), ['automation', 'task', 'under', 'limit', 'cursor'], {
  automation: 'Only runs of this automation.',
  task: 'Only runs that created this task.',
  under: 'Only runs in this project.',
  limit: 'Maximum runs (1 to 200). Defaults to 50.',
  cursor: '`nextCursor` of the previous page.',
}), { kind: 'command', operation: 'runList', side: 'input', path: '' });
emit('AutomationRunGetInput', pickInput(at('runGet', 'input'), ['automation', 'number'], {
  automation: 'Automation ID (for example, A1).',
  number: 'Run number within the automation.',
}), { kind: 'command', operation: 'runGet', side: 'input', path: '' });
emit('AutomationRunStopInput', pickInput(at('runStop', 'input'), ['automation', 'number', 'expectedRunVersion'], {
  automation: 'Automation ID (for example, A1).',
  number: 'Run number within the automation.',
  expectedRunVersion: 'The `version` of the run you read; a run that changed since is refused (`conflict`).',
}), { kind: 'command', operation: 'runStop', side: 'input', path: '' });

// ---- selected result wrappers (same command's selected fields) ----
emit('AutomationListResult', z.strictObject({ automations: z.array(listEntry.schema) }),
  { kind: 'selection', operation: 'list', side: 'output', path: 'automations[]', fields: 'the public entry fields' });
emit('AutomationGetResult', z.strictObject({ automation: automationView.schema }),
  { kind: 'selection', operation: 'get', side: 'output', path: 'automation', fields: 'the public automation fields' });

// ---- source guard: only the command registrations and the named shared schemas ----
const allowedShared = new Set(Object.keys(sharedSchemas));
for (const entry of emissions) {
  if (entry.source.kind === 'shared') {
    if (!allowedShared.has(entry.source.name)) throw new Error('Unknown shared source: ' + entry.source.name);
  } else if (!(entry.source.operation in automationCommands)) {
    throw new Error('Unknown command source: ' + entry.source.operation);
  }
}

const inputTypeNames = new Set([
  'AutomationListInput', 'AutomationGetInput', 'AutomationSignalInput',
  'AutomationRunListInput', 'AutomationRunGetInput', 'AutomationRunStopInput',
]);

function render(): string {
  const header = '// Generated by packages/alpacawork-sdk/scripts/generate.ts from registered server commands and named contract schemas.\n' +
    '// Do not edit by hand. Run: pnpm --filter @alpacakit/alpacawork-sdk generate\n\n';
  const types = emissions.map(entry => {
    const text = schemaTypes(entry.name, entry.schema, typeNameOf, entry.io);
    const bare = text.replace(/\/\*\*[\s\S]*?\*\//g, '');
    if (/\b(?:unknown|any)\b/.test(bare)) {
      throw new Error('The generated type ' + entry.name + ' contains unknown/any; choose a declared contract type');
    }
    return text;
  }).join('\n\n');
  const shapes = emissions.filter(entry => entry.shape).map(entry => {
    const shape = schemaShape(entry.name, entry.schema, typeNameOf);
    return '  ' + JSON.stringify(entry.name) + ': ' + JSON.stringify(shape, null, 2).replace(/\n/g, '\n  ');
  }).join(',\n');
  const manual = [
    '/**\n' +
    ' * What to do next.\n' +
    ' * - fix: refused as sent; nothing was saved. Change the input or give up.\n' +
    ' * - reread: something changed elsewhere; nothing was saved. Read the latest, then decide.\n' +
    ' * - later: not accepted right now; nothing was saved. The same call may be made again shortly.\n' +
    ' * - check: not confirmed; a write may have been saved. Check before writing again.\n' +
    ' */\n' +
    'export type Retry = ' + Object.values(RETRY).map(value => JSON.stringify(value)).join(' | ') + ';',
    'export type ProblemCode =\n  | ' + Object.values(PROBLEM_CODE).map(value => JSON.stringify(value)).join('\n  | ') + ';',
    'export const PROBLEM_CODES = [\n  ' +
      Object.values(PROBLEM_CODE).map(value => JSON.stringify(value)).join(',\n  ') + ',\n] as const satisfies readonly ProblemCode[];',
    'export const RETRY_VALUES = [' + Object.values(RETRY).map(value => JSON.stringify(value)).join(', ') +
      '] as const satisfies readonly Retry[];',
  ].join('\n\n');
  const routes = 'export const automationRoutes = {\n' +
    (Object.keys(automationCommands) as AutomationOperation[]).map(operation => {
      const definition = command(operation);
      return '  ' + operation + ': { method: ' + JSON.stringify(definition.method) +
        ', path: ' + JSON.stringify(definition.path) + ' }';
    }).join(',\n') + '\n} as const;';
  const responseShapes = 'export const automationResponseShapes = {\n' +
    (Object.keys(automationResultTypes) as AutomationOperation[]).map(operation =>
      '  ' + operation + ': ' + JSON.stringify(automationResultTypes[operation])).join(',\n') + '\n} as const;';
  const listResultTable = { automations: [listEntry.table] };
  const getResultTable = { automation: automationView.table };
  const projections = 'export const automationProjections = {\n' +
    '  list: ' + JSON.stringify(listResultTable, null, 2).replace(/\n/g, '\n  ') + ',\n' +
    '  get: ' + JSON.stringify(getResultTable, null, 2).replace(/\n/g, '\n  ') + ',\n' +
    '} as const;';
  const hook = [
    'export const automationHookPath = ' + AUTOMATION_HOOK_PATH.toString() + ';',
    'export const automationHookKeyHeader = ' + JSON.stringify(AUTOMATION_HOOK_KEY_HEADER) + ';',
    'export const automationHookKeyMax = ' + AUTOMATION_HOOK_KEY_MAX + ';',
    'export const automationHookStatus = ' + JSON.stringify(AUTOMATION_HOOK_STATUS) + ' as const;',
  ].join('\n');
  const recovery = [
    'export const recoveryProtocol = ' + RECOVERY_PROTOCOL + ';',
    'export const restoreHeader = ' + JSON.stringify(RESTORE_HEADER) + ';',
    'export const initialRestoreId = ' + JSON.stringify(INITIAL_RESTORE_ID) + ';',
  ].join('\n');
  return header + types + '\n\n' + manual + '\n\n' + 'export const automationShapes = {\n' + shapes + '\n} as const;' +
    '\n\n' + responseShapes + '\n\n' + routes + '\n\n' + projections + '\n\n' + hook + '\n\n' + recovery + '\n';
}

const output = fileURLToPath(new URL('../src/contract.generated.ts', import.meta.url));
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) writeFileSync(output, render());

export { render };
