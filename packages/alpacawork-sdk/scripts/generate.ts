/**
 * Writes `src/contract.generated.ts` from the server contract. Run:
 * `pnpm --filter @alpacakit/alpacawork-sdk generate`.
 * Every generated type and answer shape is resolved from a source: either its own command registration (input or
 * output, at a path) or a named shared contract schema. A selection rule can choose fields from that source, but a
 * definition cannot be passed in.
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
import { automationSignalResultSchema } from '@alpacawork/contract/automation';
import { issueSchema } from '@alpacawork/contract/problem';
import { taskStateSchema } from '@alpacawork/contract/fields';
import { commandCatalog } from '@alpacawork/contract/commands';
import { INITIAL_RESTORE_ID, RECOVERY_PROTOCOL, RESTORE_HEADER } from '@alpacawork/contract/recovery';
import { schemaShape, schemaTypes, typeName } from '@alpacawork/contract/declaration-types';
import { automationCommands, automationResultTypes, type AutomationOperation } from './surface.ts';

type Projection = true | { [key: string]: Projection } | [Projection];

/** A selection rule applies to the definition resolved from a source; it cannot supply a definition itself. */
type FieldRule =
  | true
  | { readonly doc: string; readonly rule: FieldRule }
  | { readonly ref: string }
  | { readonly object: Readonly<Record<string, FieldRule>> }
  | { readonly input: Readonly<Record<string, FieldRule>> }
  | { readonly array: FieldRule }
  | { readonly unwrap: FieldRule }
  | { readonly nullable: FieldRule };

type Source =
  | { readonly kind: 'command'; readonly operation: AutomationOperation; readonly side: 'input' | 'output'; readonly path: readonly string[] }
  | { readonly kind: 'shared'; readonly name: string };

type Emission = { name: string; schema: z.ZodType; io: 'input' | 'output'; source: Source; shape: boolean };

const names = new Map<z.ZodType, string>();
const namedSchemas = new Map<string, z.ZodType>();
const namedProjections = new Map<string, Projection>();
const emissions: Emission[] = [];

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
  AutomationSignalResult: automationSignalResultSchema,
};
if (sharedSchemas.AutomationSignalResult !== automationSignalResultSchema) {
  throw new Error('The hook result must come from automationSignalResultSchema');
}

type Command = { schema: z.ZodType; output: z.ZodType; path: string; method: 'GET' | 'POST' | 'PUT' };
const commands = new Map(commandCatalog.commands.map(row => [row.id, row as unknown as Command]));
function command(operation: AutomationOperation): Command {
  const found = commands.get(automationCommands[operation] as never);
  if (!found) throw new Error('Missing contract command: ' + automationCommands[operation]);
  return found;
}

const object = (schema: z.ZodType) => schema as unknown as { shape: Record<string, any> };
const element = (schema: z.ZodType) => (schema as any).element as z.ZodType;
const unwrap = (schema: z.ZodType) => {
  if (!(schema instanceof z.ZodNullable)) throw new Error('A source expected to be nullable is not');
  return (schema as any).unwrap() as z.ZodType;
};
const isNullable = (schema: z.ZodType) => schema instanceof z.ZodNullable;

function resolveSource(source: Source): z.ZodType {
  if (source.kind === 'shared') {
    const found = sharedSchemas[source.name];
    if (!found) throw new Error('Unknown shared source: ' + source.name);
    return found;
  }
  let current = source.side === 'input' ? command(source.operation).schema : command(source.operation).output;
  for (let index = 0; index < source.path.length; index++) {
    const step = source.path[index]!;
    if (step === 'element') current = element(current);
    else if (step === 'unwrap') current = unwrap(current);
    else if (step === 'option') {
      const kind = source.path[++index];
      const options = (current as any).options as z.ZodType[] | undefined;
      if (!options) throw new Error('The registered ' + source.operation + ' ' + source.side + ' has no union at ' + source.path.join('.'));
      const found = options.find(option => kindOf(option) === kind);
      if (!found) throw new Error('The registered ' + source.operation + ' ' + source.side + ' has no option ' + kind);
      current = found;
    } else current = object(current).shape[step];
    if (!current) throw new Error('The registered ' + source.operation + ' ' + source.side + ' has no ' + source.path.join('.'));
  }
  return current;
}

function applyRule(schema: z.ZodType, rule: FieldRule): z.ZodType {
  if (rule === true) return schema;
  if ('doc' in rule) return applyRule(schema, rule.rule).describe(rule.doc);
  if ('ref' in rule) {
    const found = namedSchemas.get(rule.ref);
    if (!found) throw new Error('Unknown generated type reference: ' + rule.ref);
    return found;
  }
  if ('object' in rule) {
    const source = object(schema).shape;
    const shape: Record<string, any> = {};
    for (const [key, child] of Object.entries(rule.object)) {
      const field = source[key];
      if (!field) throw new Error('The selected definition has no field: ' + key);
      shape[key] = applyRule(field, child);
    }
    return z.strictObject(shape as z.ZodRawShape);
  }
  if ('input' in rule) {
    const source = object(schema).shape;
    for (const [key, field] of Object.entries(source)) {
      if (key in rule.input) continue;
      if (!(field?.isOptional?.() || field instanceof z.ZodDefault)) {
        throw new Error('The SDK would omit a required input field: ' + key);
      }
    }
    return applyRule(schema, { object: rule.input });
  }
  if ('array' in rule) return z.array(applyRule(element(schema), rule.array));
  if ('unwrap' in rule) return applyRule(unwrap(schema), rule.unwrap);
  if ('nullable' in rule) return applyRule(unwrap(schema), rule.nullable).nullable();
  throw new Error('Unknown selection rule');
}

function projectionOf(rule: FieldRule): Projection {
  if (rule === true) return true;
  if ('doc' in rule) return projectionOf(rule.rule);
  if ('ref' in rule) {
    const found = namedProjections.get(rule.ref);
    if (!found) throw new Error('Unknown generated projection reference: ' + rule.ref);
    return found;
  }
  if ('object' in rule) {
    const table: { [key: string]: Projection } = {};
    for (const [key, child] of Object.entries(rule.object)) table[key] = projectionOf(child);
    return table;
  }
  if ('input' in rule) return projectionOf({ object: rule.input });
  if ('array' in rule) return [projectionOf(rule.array)];
  if ('unwrap' in rule) return projectionOf(rule.unwrap);
  if ('nullable' in rule) return projectionOf(rule.nullable);
  throw new Error('Unknown selection rule');
}

function emit(name: string, source: Source, rule: FieldRule = true,
  options: { io?: 'input' | 'output'; description?: string; shape?: boolean } = {}): z.ZodType {
  const base = resolveSource(source);
  const derived = applyRule(base, rule);
  const target = options.description ? derived.describe(options.description) : derived;
  // A plain emission names its source definition; a selected emission names only its selected schema.
  if (derived === base) names.set(base, name);
  names.set(target, name);
  namedSchemas.set(name, target);
  namedProjections.set(name, projectionOf(rule));
  emissions.push({ name, schema: target, io: options.io ?? 'output', source, shape: options.shape ?? true });
  return target;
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

const commandSource = (operation: AutomationOperation, side: 'input' | 'output', path: readonly string[] = []): Source =>
  ({ kind: 'command', operation, side, path });
const sharedSource = (name: string): Source => ({ kind: 'shared', name });

// The hook acceptance schema is the shared result; the direct signal output must be identical.
sameType(resolveSource(commandSource('signal', 'output')), resolveSource(sharedSource('AutomationSignalResult')),
  'automation/signal result and hook result');

// ---- shared contract schemas ----
const sharedDocs: Record<string, string> = {
  TaskState: 'Task state including `held` (a task\'s current state as recorded on a run).',
};
for (const name of Object.keys(sharedSchemas)) {
  emit(name, sharedSource(name), true, { shape: name !== 'Issue', ...(sharedDocs[name] ? { description: sharedDocs[name] } : {}) });
}

// Both run shapes carry the same state schema. The shared public type must match it; otherwise generation stops.
const runStateGet = commandSource('runGet', 'output', ['run', 'state']);
const runStateList = commandSource('runList', 'output', ['runs', 'element', 'state']);
sameType(resolveSource(runStateGet), resolveSource(runStateList), 'automation run state');
emit('AutomationRunState', runStateGet);

// ---- events (owning command: automation/run/get) ----
const eventSchema = resolveSource(commandSource('runGet', 'output', ['event', 'unwrap']));
const eventOptions = (eventSchema as any).options as z.ZodType[] | undefined;
if (!eventOptions) throw new Error('The registered run event is not a union');
for (const option of eventOptions) {
  const kind = kindOf(option);
  if (!kind) throw new Error('The registered run event has an option without a kind');
  emit(typeName(kind) + 'Event', commandSource('runGet', 'output', ['event', 'unwrap', 'option', kind]));
}
emit('AutomationEvent', commandSource('runGet', 'output', ['event', 'unwrap']));

// ---- run and receipt shapes ----
emit('AutomationOperationCode', commandSource('runGet', 'output', ['run', 'operations', 'element', 'code', 'unwrap']));
emit('AutomationRunOperation', commandSource('runGet', 'output', ['run', 'operations', 'element']));
emit('AutomationRun', commandSource('runGet', 'output', ['run']), true,
  { description: 'One run of an automation (`automation run get`).' });
emit('AutomationRunSummary', commandSource('runList', 'output', ['runs', 'element']), true,
  { description: 'One row of `automation run list`: a run without its report, operations and output.' });
emit('AutomationRunListResult', commandSource('runList', 'output'));
emit('AutomationRunGetResult', commandSource('runGet', 'output'));
emit('AutomationRunStopResult', commandSource('runStop', 'output'));

// ---- trigger summaries: one selection rule, each operation's own fields ----
const triggerRule: FieldRule = {
  object: {
    event: { doc: 'Trigger kind of the version.', rule: true },
    where: { doc: 'The `config.on.where` the version declares, or null.', rule: true },
  },
};
const triggerSources = [
  commandSource('list', 'output', ['automations', 'element', 'latest', 'when']),
  commandSource('list', 'output', ['automations', 'element', 'live', 'unwrap', 'when']),
  commandSource('get', 'output', ['automation', 'latest', 'facts', 'when']),
  commandSource('get', 'output', ['automation', 'live', 'unwrap', 'facts', 'when']),
];
for (const source of triggerSources.slice(1)) {
  sameType(applyRule(resolveSource(triggerSources[0]!), triggerRule), applyRule(resolveSource(source), triggerRule),
    'trigger summary');
}
emit('AutomationTriggerSummary', triggerSources[0]!, triggerRule);

// ---- limits: latest and live must agree ----
const latestLimits = commandSource('get', 'output', ['automation', 'latest', 'facts', 'limits']);
const liveLimits = commandSource('get', 'output', ['automation', 'live', 'unwrap', 'facts', 'limits']);
sameType(resolveSource(latestLimits), resolveSource(liveLimits), 'automation limits');
emit('AutomationLimits', latestLimits, true, { description: 'Execution limits of the saved version.' });

// ---- version summaries: latest and live must agree ----
const versionRule: FieldRule = {
  object: {
    digest: { doc: 'Digest of the saved version.', rule: true },
    savedAt: { doc: 'When the version was saved.', rule: true },
    facts: {
      object: {
        when: { ref: 'AutomationTriggerSummary' },
        limits: { ref: 'AutomationLimits' },
      },
    },
  },
};
const latestVersion = commandSource('get', 'output', ['automation', 'latest']);
const liveVersion = commandSource('get', 'output', ['automation', 'live', 'unwrap']);
sameType(applyRule(resolveSource(latestVersion), versionRule), applyRule(resolveSource(liveVersion), versionRule),
  'version summary');
emit('AutomationVersionSummary', latestVersion, versionRule);

// ---- list entry: every field and null wrapper from automation/list itself ----
const listEntrySource = commandSource('list', 'output', ['automations', 'element']);
const listLastRun = commandSource('list', 'output', ['automations', 'element', 'lastRun', 'unwrap']);
const lastRunRule: FieldRule = {
  object: {
    number: true, state: true, at: true, lastAt: true, httpStatus: true,
    tasks: { array: { object: { id: true, title: true } } },
  },
};
emit('AutomationLastRun', listLastRun, lastRunRule);
const listEntryRule: FieldRule = {
  object: {
    id: true, project: true, name: true, enabled: true, disabledReason: true, awaitingEnable: true,
    everEnabled: true, nextAt: true,
    hook: { object: { exists: true } },
    pendingSignal: { nullable: { object: { count: true, firstAt: true, lastAt: true } } },
    lastRun: { nullable: { ref: 'AutomationLastRun' } },
    latest: { object: { when: { ref: 'AutomationTriggerSummary' }, timezone: true } },
    live: { nullable: { object: { when: { ref: 'AutomationTriggerSummary' }, timezone: true } } },
  },
};
emit('AutomationListEntry', listEntrySource, listEntryRule);

// ---- detail automation: latest, live and lastRun from automation/get itself ----
const automationSource = commandSource('get', 'output', ['automation']);
const automationRule: FieldRule = {
  object: {
    id: true, project: true, name: true, enabled: true, disabledReason: true, awaitingEnable: true,
    everEnabled: true, nextAt: true,
    hook: { object: { exists: true } },
    pendingSignal: { nullable: { object: { count: true, firstAt: true, lastAt: true } } },
    lastRun: { nullable: { object: {
      number: true, state: true, at: true, lastAt: true, httpStatus: true,
      tasks: { array: { object: { id: true, title: true } } },
      event: true,
    } } },
    latest: { ref: 'AutomationVersionSummary' },
    live: { nullable: { ref: 'AutomationVersionSummary' } },
  },
};
emit('Automation', automationSource, automationRule);

// ---- inputs (each operation's own command input) ----
const inputRule = (fields: Readonly<Record<string, FieldRule>>): FieldRule => ({ input: fields });
emit('AutomationListInput', commandSource('list', 'input'), inputRule({
  under: { doc: 'Project ID (for example, P1). Omit to list every automation.', rule: true },
}), { shape: false });
emit('AutomationGetInput', commandSource('get', 'input'), inputRule({
  automation: { doc: 'Automation ID (for example, A1).', rule: true },
}), { shape: false });
emit('AutomationSignalInput', commandSource('signal', 'input'), inputRule({
  automation: { doc: 'Automation ID (for example, A1).', rule: true },
  data: { doc: 'JSON reference data (up to 64 KiB, depth 8). Arrives as `event.items[].data`.', rule: true },
  key: { doc: 'Retry key for this occurrence (1 to 512 characters). Arrives as `event.items[].key`.', rule: true },
}), { shape: false });
emit('AutomationRunListInput', commandSource('runList', 'input'), inputRule({
  automation: { doc: 'Only runs of this automation.', rule: true },
  task: { doc: 'Only runs that created this task.', rule: true },
  under: { doc: 'Only runs in this project.', rule: true },
  limit: { doc: 'Maximum runs (1 to 200). Defaults to 50.', rule: true },
  cursor: { doc: '`nextCursor` of the previous page.', rule: true },
}), { shape: false });
emit('AutomationRunGetInput', commandSource('runGet', 'input'), inputRule({
  automation: { doc: 'Automation ID (for example, A1).', rule: true },
  number: { doc: 'Run number within the automation.', rule: true },
}), { shape: false });
emit('AutomationRunStopInput', commandSource('runStop', 'input'), inputRule({
  automation: { doc: 'Automation ID (for example, A1).', rule: true },
  number: { doc: 'Run number within the automation.', rule: true },
  expectedRunVersion: { doc: 'The `version` of the run you read; a run that changed since is refused (`conflict`).', rule: true },
}), { shape: false });

// ---- selected result wrappers (same command's selected fields) ----
emit('AutomationListResult', commandSource('list', 'output'), { object: { automations: { array: { ref: 'AutomationListEntry' } } } });
emit('AutomationGetResult', commandSource('get', 'output'), { object: { automation: { ref: 'Automation' } } });

const resultProjection = (name: string): Projection => {
  const found = namedProjections.get(name);
  if (!found) throw new Error('Missing generated projection for ' + name);
  return found;
};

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
  const projections = 'export const automationProjections = {\n' +
    '  list: ' + JSON.stringify(resultProjection('AutomationListResult'), null, 2).replace(/\n/g, '\n  ') + ',\n' +
    '  get: ' + JSON.stringify(resultProjection('AutomationGetResult'), null, 2).replace(/\n/g, '\n  ') + ',\n' +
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
