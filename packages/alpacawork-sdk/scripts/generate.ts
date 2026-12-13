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
  automationDeclarationNamedTypes, automationDeclarationTypeName, automationEventKindSchema, automationEventReferenceSchema,
  automationEventSchema, automationEvents, automationListEntrySchema, automationProgramErrorSchema,
  automationProgramFactsSchema, automationProgramInputs, automationProgramRunReceiptSchema,
  automationProgramRunSchema, automationProgramRunsViewSchema, automationProgramRunViewSchema,
  automationProgramViewSchema, automationVersionSchema,
} from '@alpacawork/contract/automation-program';
import { automationListInput, automationSignalResultSchema, automationTargetInput } from '@alpacawork/contract/automation';
import { commandCatalog } from '@alpacawork/contract/commands';
import { taskStateSchema } from '@alpacawork/contract/fields';
import { INITIAL_RESTORE_ID, RECOVERY_PROTOCOL, RESTORE_HEADER } from '@alpacawork/contract/recovery';
import { schemaTypes, typeName } from '@alpacawork/contract/declaration-types';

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
function command(id: string): Command {
  const found = commands.get(id as never);
  if (!found) throw new Error('Missing contract command: ' + id);
  return found;
}

const withDoc = (schema: z.ZodType, text: string) => schema.describe(text);
const object = (schema: z.ZodType) => schema as unknown as { shape: Record<string, any> };

/** Inputs are the shape after HTTP parsing (`z.output`); a `.default()` field may be left out by the caller. */
function pickInput(schema: z.ZodType, keys: readonly string[], docs: Record<string, string> = {}): z.ZodType {
  const shape: Record<string, any> = {};
  for (const key of keys) {
    const field = object(schema).shape[key];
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

// ---- shared types ----
emit('Json', registered('Json'));
emit('TaskBaseState', registered('TaskBaseState'));
emit('TaskRunState', registered('TaskRunState'));
emit('TaskState', taskStateSchema, 'output', 'Task state including `held` (a task\'s current state as recorded on a run).');
emit('AutomationEventKind', automationEventKindSchema);
emit('AutomationRunState', object(automationProgramRunSchema).shape.state!);
const operationSchema = object(automationProgramRunSchema).shape.operations!.element;
emit('AutomationOperationCode', object(operationSchema).shape.code!.unwrap());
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
for (const [kind, row] of Object.entries(automationEvents)) emit(typeName(kind) + 'Event', row.event);
emit('AutomationEvent', automationEventSchema);

// ---- run and receipt shapes ----
emit('AutomationEventReference', automationEventReferenceSchema);
emit('AutomationRunError', automationProgramErrorSchema);
emit('AutomationRunOperation', operationSchema);
emit('AutomationRun', automationProgramRunSchema, 'output', 'One run of an automation (`automation run get`).');
emit('AutomationRunSummary', automationProgramRunsViewSchema.shape.runs.element, 'output',
  'One row of `automation run list`: a run without its report, operations and output.');
emit('AutomationSignalResult', automationSignalResultSchema);
emit('AutomationRunListResult', automationProgramRunsViewSchema);
emit('AutomationRunGetResult', automationProgramRunViewSchema);
emit('AutomationRunStopResult', automationProgramRunReceiptSchema);

// ---- automation summaries ----
const whenSchema = automationProgramFactsSchema.shape.when;
const triggerSummary = select(whenSchema, { event: true, where: true }, {
  event: 'Trigger kind of the version.',
  where: 'The `config.on.where` the version declares, or null.',
});
emit('AutomationTriggerSummary', triggerSummary.schema);
const limitsSchema = emit('AutomationLimits', automationProgramFactsSchema.shape.limits, 'output',
  'Execution limits of the saved version.');
const factsSchema = select(automationVersionSchema.shape.facts, {
  when: triggerSummary,
  limits: { schema: limitsSchema, table: true },
});
const versionSummary: Selection = {
  schema: z.strictObject({
    digest: withDoc(automationVersionSchema.shape.digest, 'Digest of the saved version.'),
    savedAt: withDoc(automationVersionSchema.shape.savedAt, 'When the version was saved.'),
    facts: factsSchema.schema,
  }),
  table: { digest: true, savedAt: true, facts: factsSchema.table },
};
emit('AutomationVersionSummary', versionSummary.schema);
const lastRunBase = object(automationListEntrySchema).shape.lastRun!.unwrap();
const lastRun = select(lastRunBase, {
  number: true, state: true, at: true, lastAt: true, httpStatus: true,
  tasks: array(select(object(lastRunBase).shape.tasks!.element, { id: true, title: true })),
});
emit('AutomationLastRun', lastRun.schema);
const listedVersion = object(automationListEntrySchema).shape.latest!;
const listedVersionSelection = select(listedVersion, { when: triggerSummary, timezone: true });
const listEntry = select(automationListEntrySchema, {
  id: true, project: true, name: true, enabled: true, disabledReason: true, awaitingEnable: true,
  everEnabled: true, nextAt: true,
  hook: select(object(automationListEntrySchema).shape.hook!, { exists: true }),
  pendingSignal: nullable(select(object(automationListEntrySchema).shape.pendingSignal!.unwrap(),
    { count: true, firstAt: true, lastAt: true })),
  lastRun: nullable(lastRun),
  latest: listedVersionSelection,
  live: nullable(listedVersionSelection),
});
emit('AutomationListEntry', listEntry.schema);
const viewLastRunBase = automationProgramViewSchema.shape.lastRun!.unwrap();
const viewLastRun = select(viewLastRunBase, {
  number: true, state: true, at: true, lastAt: true, httpStatus: true,
  tasks: array(select(object(viewLastRunBase).shape.tasks!.element, { id: true, title: true })),
  event: true,
});
const automationView = select(automationProgramViewSchema, {
  id: true, project: true, name: true, enabled: true, disabledReason: true, awaitingEnable: true,
  everEnabled: true, nextAt: true,
  hook: select(automationProgramViewSchema.shape.hook, { exists: true }),
  pendingSignal: nullable(select(automationProgramViewSchema.shape.pendingSignal!.unwrap(),
    { count: true, firstAt: true, lastAt: true })),
  lastRun: nullable(viewLastRun),
  latest: versionSummary,
  live: nullable(versionSummary),
});
emit('Automation', automationView.schema);

// ---- inputs ----
emit('AutomationListInput', pickInput(automationListInput, ['under'], {
  under: 'Project ID (for example, P1). Omit to list every automation.',
}));
emit('AutomationGetInput', pickInput(automationTargetInput, ['automation'], {
  automation: 'Automation ID (for example, A1).',
}));
emit('AutomationSignalInput', pickInput(command('automation/signal').schema, ['automation', 'data', 'key'], {
  automation: 'Automation ID (for example, A1).',
  data: 'JSON reference data (up to 64 KiB, depth 8). Arrives as `event.items[].data`.',
  key: 'Retry key for this occurrence (1 to 512 characters). Arrives as `event.items[].key`.',
}));
emit('AutomationRunListInput', pickInput(automationProgramInputs.runs, ['automation', 'task', 'under', 'limit', 'cursor'], {
  automation: 'Only runs of this automation.',
  task: 'Only runs that created this task.',
  under: 'Only runs in this project.',
  limit: 'Maximum runs (1 to 200). Defaults to 50.',
  cursor: '`nextCursor` of the previous page.',
}));
emit('AutomationRunGetInput', pickInput(command('automation/run/get').schema, ['automation', 'number'], {
  automation: 'Automation ID (for example, A1).',
  number: 'Run number within the automation.',
}));
emit('AutomationRunStopInput', pickInput(command('automation/run/stop').schema, ['automation', 'number', 'expectedRunVersion'], {
  automation: 'Automation ID (for example, A1).',
  number: 'Run number within the automation.',
  expectedRunVersion: 'The `version` of the run you read; a run that changed since is refused (`conflict`).',
}));

// ---- results ----
emit('AutomationListResult', z.strictObject({ automations: z.array(listEntry.schema) }));
emit('AutomationGetResult', z.strictObject({ automation: automationView.schema }));

const typeNameOf = (schema: z.core.$ZodType): string | undefined =>
  names.get(schema as z.ZodType) ?? automationDeclarationTypeName(schema);

function render(): string {
  const header = '// Generated by packages/alpacawork-sdk/scripts/generate.ts from packages/contract.\n' +
    '// Do not edit by hand. Run: pnpm --filter @alpacakit/alpacawork-sdk generate\n\n';
  const types = emissions.map(entry => schemaTypes(entry.name, entry.schema, typeNameOf, entry.io)).join('\n\n');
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
    'export type Issue = { path: string; code: string; message: string; params?: { [key: string]: number } };',
  ].join('\n\n');
  const routes = [
    'export const automationRoutes = {',
    "  list: { method: 'GET', path: " + JSON.stringify(command('automation/list').path) + ' },',
    "  get: { method: 'GET', path: " + JSON.stringify(command('automation/get').path) + ' },',
    "  signal: { method: 'POST', path: " + JSON.stringify(command('automation/signal').path) + ' },',
    "  runList: { method: 'GET', path: " + JSON.stringify(command('automation/run/list').path) + ' },',
    "  runGet: { method: 'GET', path: " + JSON.stringify(command('automation/run/get').path) + ' },',
    "  runStop: { method: 'POST', path: " + JSON.stringify(command('automation/run/stop').path) + ' },',
    '} as const;',
  ].join('\n');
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
  return header + types + '\n\n' + manual + '\n\n' + routes + '\n\n' + projections + '\n\n' + hook + '\n\n' + recovery + '\n';
}

const output = fileURLToPath(new URL('../src/contract.generated.ts', import.meta.url));
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) writeFileSync(output, render());

export { render };
