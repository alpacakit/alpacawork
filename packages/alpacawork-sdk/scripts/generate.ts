/**
 * Writes `src/contract.generated.ts` from the server contract. Run:
 * `pnpm --filter @alpacakit/alpacawork-sdk generate`.
 * The generated file is committed; `tests/alpacawork-sdk-contract.test.ts` fails when it is stale.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { RETRY, PROBLEM_CODE } from '@alpacawork/core/codes';
import { AUTOMATION_HOOK_KEY_HEADER, AUTOMATION_HOOK_KEY_MAX, AUTOMATION_HOOK_PATH, AUTOMATION_HOOK_STATUS }
  from '@alpacawork/contract/automation-hook';
import {
  automationDeclarationNamedTypes, automationDeclarationTypeName, automationEvents,
} from '@alpacawork/contract/automation-program';
import { issueSchema } from '@alpacawork/contract/problem';
import { commandCatalog } from '@alpacawork/contract/commands';
import { INITIAL_RESTORE_ID, RECOVERY_PROTOCOL, RESTORE_HEADER } from '@alpacawork/contract/recovery';
import { schemaShape, schemaTypes, typeName } from '@alpacawork/contract/declaration-types';
import { automationCommands, automationResultTypes, type AutomationOperation } from './surface.ts';

type Projection = true | { [key: string]: Projection } | [Projection];
type Selection = { schema: z.ZodType; table: Projection };
type Emission = { name: string; schema: z.ZodType; io: 'input' | 'output' };

const names = new Map<z.ZodType, string>();
const emissions: Emission[] = [];

function emit(name: string, schema: z.ZodType, io: 'input' | 'output' = 'output', description?: string): z.ZodType {
  const target = description ? schema.describe(description) : schema;
  names.set(schema, name);
  names.set(target, name);
  emissions.push({ name, schema: target, io });
  return target;
}

const registry = new Map(automationDeclarationNamedTypes.map(entry => [entry.name, entry]));
function registered(name: string): z.ZodType {
  const entry = registry.get(name);
  if (!entry) throw new Error('Missing registered contract type: ' + name);
  return entry.schema;
}

type Command = { schema: z.ZodType; output: z.ZodType; path: string; method: 'GET' | 'POST' | 'PUT' };
const commands = new Map(commandCatalog.commands.map(row => [row.id, row as unknown as Command]));
function command(operation: AutomationOperation): Command {
  const found = commands.get(automationCommands[operation] as never);
  if (!found) throw new Error('Missing contract command: ' + automationCommands[operation]);
  return found;
}

const withDoc = (schema: z.ZodType, text: string) => {
  const described = schema.describe(text);
  const name = names.get(schema);
  if (name) names.set(described, name);
  return described;
};
const object = (schema: z.ZodType) => schema as unknown as { shape: Record<string, any> };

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

// ---- registered command outputs ----
const listOutput = command('list').output;
const getOutput = command('get').output;
const signalOutput = command('signal').output;
const runListOutput = command('runList').output;
const runGetOutput = command('runGet').output;
const runStopOutput = command('runStop').output;

const listEntrySchema = object(listOutput).shape.automations!.element;
const viewSchema = object(getOutput).shape.automation!;
const versionSchema = object(viewSchema).shape.latest!;
const factsSchema = object(versionSchema).shape.facts!;
const whenSchema = object(factsSchema).shape.when!;
const limitsSchema = object(factsSchema).shape.limits!;
const lastRunBase = object(listEntrySchema).shape.lastRun!.unwrap();
const listedVersion = object(listEntrySchema).shape.latest!;
const viewLastRunBase = object(viewSchema).shape.lastRun!.unwrap();
const runSchema = object(runGetOutput).shape.run!;
const runSummarySchema = object(runListOutput).shape.runs!.element;
const eventSchema = object(runGetOutput).shape.event!.unwrap();
const eventRef = object(runSchema).shape.event!;
const eventKind = object(eventRef).shape.kind!;
const runState = object(runSchema).shape.state!;
const runError = object(runSchema).shape.error!.unwrap();
const operationSchema = object(runSchema).shape.operations!.element;
const operationCode = object(operationSchema).shape.code!.unwrap();
const taskState = object(operationSchema).shape.taskState!.unwrap();
const operationInput = object(operationSchema).shape.input!;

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

const eventOptions = (eventSchema as any).options as z.ZodType[] | undefined;
if (!eventOptions) throw new Error('The registered run event is not a union');
const eventByKind = new Map<string, z.ZodType>();
for (const option of eventOptions) {
  const kind = kindOf(option);
  if (!kind) throw new Error('The registered run event has an option without a kind');
  eventByKind.set(kind, option);
}

// ---- shared types ----
emit('Json', operationInput);
emit('TaskBaseState', registered('TaskBaseState'));
emit('TaskRunState', registered('TaskRunState'));
emit('TaskState', taskState, 'output', 'Task state including `held` (a task\'s current state as recorded on a run).');
emit('AutomationEventKind', eventKind);
emit('AutomationRunState', runState);
emit('AutomationOperationCode', operationCode);
emit('AutomationOrigin', registered('AutomationOrigin'));
emit('EventTask', registered('EventTask'));
emit('HumanMessageType', registered('HumanMessageType'));
emit('AiMessageType', registered('AiMessageType'));
emit('HumanMessageRole', registered('HumanMessageRole'));
emit('AiRole', registered('AiRole'));
emit('RunFailureReason', registered('RunFailureReason'));
emit('TaskRun', registered('TaskRun'));
emit('SignalSender', registered('SignalSender'));
emit('SignalItem', registered('SignalItem'));

// ---- events ----
for (const kind of Object.keys(automationEvents)) {
  const event = eventByKind.get(kind);
  if (!event) throw new Error('The registered run event is missing ' + kind);
  emit(typeName(kind) + 'Event', event);
}
emit('AutomationEvent', eventSchema);

// ---- run and receipt shapes ----
emit('AutomationEventReference', eventRef);
emit('AutomationRunError', runError);
emit('AutomationRunOperation', operationSchema);
emit('AutomationRun', runSchema, 'output', 'One run of an automation (`automation run get`).');
emit('AutomationRunSummary', runSummarySchema, 'output',
  'One row of `automation run list`: a run without its report, operations and output.');
emit('AutomationSignalResult', signalOutput);
emit('AutomationRunListResult', runListOutput);
emit('AutomationRunGetResult', runGetOutput);
emit('AutomationRunStopResult', runStopOutput);

// ---- automation summaries ----
const triggerSummary = select(whenSchema, { event: true, where: true }, {
  event: 'Trigger kind of the version.',
  where: 'The `config.on.where` the version declares, or null.',
});
emit('AutomationTriggerSummary', triggerSummary.schema);
const limits = emit('AutomationLimits', limitsSchema, 'output', 'Execution limits of the saved version.');
const facts = select(factsSchema, { when: triggerSummary, limits: { schema: limits, table: true } });
const versionSummary: Selection = {
  schema: z.strictObject({
    digest: withDoc(object(versionSchema).shape.digest, 'Digest of the saved version.'),
    savedAt: withDoc(object(versionSchema).shape.savedAt, 'When the version was saved.'),
    facts: facts.schema,
  }),
  table: { digest: true, savedAt: true, facts: facts.table },
};
emit('AutomationVersionSummary', versionSummary.schema);
const lastRun = select(lastRunBase, {
  number: true, state: true, at: true, lastAt: true, httpStatus: true,
  tasks: array(select(object(lastRunBase).shape.tasks!.element, { id: true, title: true })),
});
emit('AutomationLastRun', lastRun.schema);
const listedVersionSelection = select(listedVersion, { when: triggerSummary, timezone: true });
const listEntry = select(listEntrySchema, {
  id: true, project: true, name: true, enabled: true, disabledReason: true, awaitingEnable: true,
  everEnabled: true, nextAt: true,
  hook: select(object(listEntrySchema).shape.hook!, { exists: true }),
  pendingSignal: nullable(select(object(listEntrySchema).shape.pendingSignal!.unwrap(),
    { count: true, firstAt: true, lastAt: true })),
  lastRun: nullable(lastRun),
  latest: listedVersionSelection,
  live: nullable(listedVersionSelection),
});
emit('AutomationListEntry', listEntry.schema);
const viewLastRun = select(viewLastRunBase, {
  number: true, state: true, at: true, lastAt: true, httpStatus: true,
  tasks: array(select(object(viewLastRunBase).shape.tasks!.element, { id: true, title: true })),
  event: true,
});
const automationView = select(viewSchema, {
  id: true, project: true, name: true, enabled: true, disabledReason: true, awaitingEnable: true,
  everEnabled: true, nextAt: true,
  hook: select(object(viewSchema).shape.hook!, { exists: true }),
  pendingSignal: nullable(select(object(viewSchema).shape.pendingSignal!.unwrap(),
    { count: true, firstAt: true, lastAt: true })),
  lastRun: nullable(viewLastRun),
  latest: versionSummary,
  live: nullable(versionSummary),
});
emit('Automation', automationView.schema);

// ---- inputs ----
emit('AutomationListInput', pickInput(command('list').schema, ['under'], {
  under: 'Project ID (for example, P1). Omit to list every automation.',
}));
emit('AutomationGetInput', pickInput(command('get').schema, ['automation'], {
  automation: 'Automation ID (for example, A1).',
}));
emit('AutomationSignalInput', pickInput(command('signal').schema, ['automation', 'data', 'key'], {
  automation: 'Automation ID (for example, A1).',
  data: 'JSON reference data (up to 64 KiB, depth 8). Arrives as `event.items[].data`.',
  key: 'Retry key for this occurrence (1 to 512 characters). Arrives as `event.items[].key`.',
}));
emit('AutomationRunListInput', pickInput(command('runList').schema, ['automation', 'task', 'under', 'limit', 'cursor'], {
  automation: 'Only runs of this automation.',
  task: 'Only runs that created this task.',
  under: 'Only runs in this project.',
  limit: 'Maximum runs (1 to 200). Defaults to 50.',
  cursor: '`nextCursor` of the previous page.',
}));
emit('AutomationRunGetInput', pickInput(command('runGet').schema, ['automation', 'number'], {
  automation: 'Automation ID (for example, A1).',
  number: 'Run number within the automation.',
}));
emit('AutomationRunStopInput', pickInput(command('runStop').schema, ['automation', 'number', 'expectedRunVersion'], {
  automation: 'Automation ID (for example, A1).',
  number: 'Run number within the automation.',
  expectedRunVersion: 'The `version` of the run you read; a run that changed since is refused (`conflict`).',
}));

// ---- results ----
emit('AutomationListResult', z.strictObject({ automations: z.array(listEntry.schema) }));
emit('AutomationGetResult', z.strictObject({ automation: automationView.schema }));
emit('Issue', issueSchema);

const typeNameOf = (schema: z.core.$ZodType): string | undefined =>
  names.get(schema as z.ZodType) ?? automationDeclarationTypeName(schema);

const inputTypeNames = new Set([
  'AutomationListInput', 'AutomationGetInput', 'AutomationSignalInput',
  'AutomationRunListInput', 'AutomationRunGetInput', 'AutomationRunStopInput',
]);

function render(): string {
  const header = '// Generated by packages/alpacawork-sdk/scripts/generate.ts from the registered server commands.\n' +
    '// Do not edit by hand. Run: pnpm --filter @alpacakit/alpacawork-sdk generate\n\n';
  const types = emissions.map(entry => {
    const text = schemaTypes(entry.name, entry.schema, typeNameOf, entry.io);
    const bare = text.replace(/\/\*\*[\s\S]*?\*\//g, '');
    if (/\b(?:unknown|any)\b/.test(bare)) {
      throw new Error('The generated type ' + entry.name + ' contains unknown/any; choose a declared contract type');
    }
    return text;
  }).join('\n\n');
  const shapes = emissions.filter(entry => !inputTypeNames.has(entry.name)).map(entry => {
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
