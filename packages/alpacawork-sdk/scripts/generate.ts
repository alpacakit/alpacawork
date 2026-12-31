/**
 * Writes `src/contract.generated.ts` from the server contract. Run:
 * `pnpm --filter @alpacakit/alpacawork-sdk generate`.
 *
 * Every public type is derived from one structural extraction of its registered source. A selection rule can choose
 * fields from that structure, but it cannot supply a definition. A shared name is reused only after the structure at
 * the use site (with the referenced type's selection applied) matches the public structure of that name. The answer
 * shape and the fields a call keeps are read from the same selected structure, so required/optional and null are
 * decided in one place. A structure the generator cannot express stops generation instead of becoming a wildcard.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { RETRY, PROBLEM_CODE } from '@alpacawork/core/codes';
import { AUTOMATION_HOOK_KEY_HEADER, AUTOMATION_HOOK_KEY_MAX, AUTOMATION_HOOK_PATH, AUTOMATION_HOOK_STATUS }
  from '@alpacawork/contract/automation-hook';
import {
  automationDeclarationNamedTypes, automationDeclarationTypeName, automationEventKindSchema,
  automationEventReferenceSchema, automationOperationErrorCodes, automationProgramErrorSchema,
} from '@alpacawork/contract/automation-program';
import { AUTOMATION_SIGNAL_DEPTH, JSON_VALUE_DEPTH, automationSignalResultSchema } from '@alpacawork/contract/automation';
import { issueSchema } from '@alpacawork/contract/problem';
import { taskStateSchema } from '@alpacawork/contract/fields';
import { commandCatalog } from '@alpacawork/contract/commands';
import { INITIAL_RESTORE_ID, RECOVERY_PROTOCOL, RESTORE_HEADER } from '@alpacawork/contract/recovery';
import { schemaShape, schemaTypes, typeName } from '@alpacawork/contract/declaration-types';
import { automationCommands, type AutomationOperation } from './surface.ts';

/** A selection rule applies to the structure resolved from a source; it cannot supply a structure itself. */
type FieldRule =
  | true
  | { readonly doc: string; readonly rule: FieldRule }
  | { readonly from: string; readonly doc?: string; readonly rule?: FieldRule }
  | { readonly ref: string }
  | { readonly object: Readonly<Record<string, FieldRule>> }
  | { readonly input: Readonly<Record<string, FieldRule>> }
  | { readonly array: FieldRule }
  | { readonly unwrap: FieldRule }
  | { readonly nullable: FieldRule };

type Source =
  | { readonly kind: 'command'; readonly operation: AutomationOperation; readonly side: 'input' | 'output'; readonly path: readonly string[] }
  | { readonly kind: 'shared'; readonly name: string };

type Emission = { name: string; schema: z.ZodType; io: 'input' | 'output'; shape: boolean };

/**
 * A name-free description of a registered schema. `named` records a public name that has been checked against `node`
 * (the selected structure); equality and selection always look through the name.
 */
type Structure =
  | { readonly kind: 'json'; readonly doc?: string }
  | { readonly kind: 'string' | 'number' | 'boolean' | 'null'; readonly doc?: string }
  | { readonly kind: 'literal'; readonly value: string | number | boolean | null; readonly doc?: string }
  | { readonly kind: 'enum'; readonly values: readonly (string | number | boolean | null)[]; readonly doc?: string }
  | { readonly kind: 'array'; readonly element: Structure; readonly doc?: string }
  | { readonly kind: 'record'; readonly key: Structure; readonly value: Structure; readonly doc?: string }
  | { readonly kind: 'object'; readonly fields: readonly StructureField[]; readonly doc?: string }
  | { readonly kind: 'union'; readonly options: readonly Structure[]; readonly doc?: string }
  | { readonly kind: 'nullable'; readonly inner: Structure; readonly doc?: string }
  | { readonly kind: 'named'; readonly name: string; readonly node: Structure; readonly doc?: string }
  | { readonly kind: 'unknown'; readonly doc?: string }
  | { readonly kind: 'never'; readonly doc?: string };

type StructureField = { readonly key: string; readonly optional: boolean; readonly node: Structure };

const names = new Map<z.ZodType, string>();
const emittedSources = new Map<z.ZodType, string>();
const namedStructures = new Map<string, Structure>();
const namedRules = new Map<string, FieldRule>();
const namedSchemas = new Map<string, z.ZodType>();
const namedDocs = new Map<string, string | undefined>();
const emissionIo = new Map<string, 'input' | 'output'>();
const emissions: Emission[] = [];
const resultNames = new Map<AutomationOperation, string>();
const projectedOperations = new Set<AutomationOperation>();
const inputRenames = new Map<AutomationOperation, Record<string, string>>();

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
  AutomationOrigin: registered('AutomationOrigin'),
  WaitingFor: registered('WaitingFor'),
  RunState: registered('RunState'),
  RunReplyStatus: registered('RunReplyStatus'),
  RunAutomation: registered('RunAutomation'),
  Run: registered('Run'),
  RunDetail: registered('RunDetail'),
  TaskOwner: registered('TaskOwner'),
  TaskReport: registered('TaskReport'),
  QuestionChoice: registered('QuestionChoice'),
  QuestionItem: registered('QuestionItem'),
  QuestionAnswer: registered('QuestionAnswer'),
  EventQuestionItem: registered('EventQuestionItem'),
  EventQuestion: registered('EventQuestion'),
  TaskQuestion: registered('TaskQuestion'),
  TaskRecord: registered('TaskRecord'),
  TaskSkills: registered('TaskSkills'),
  Task: registered('Task'),
  TaskDetail: registered('TaskDetail'),
  Ai: registered('Ai'),
  AutomationEventKind: automationEventKindSchema,
  EventTask: registered('EventTask'),
  AiRole: registered('AiRole'),
  Speaker: registered('Speaker'),
  EntryValue: registered('EntryValue'),
  QuestionValue: registered('QuestionValue'),
  EventActor: registered('EventActor'),
  RunFailureReason: registered('RunFailureReason'),
  TaskRun: registered('TaskRun'),
  SignalSender: registered('SignalSender'),
  SignalItem: registered('SignalItem'),
  AutomationEventReference: automationEventReferenceSchema,
  AutomationRunError: automationProgramErrorSchema,
};
const sharedInputTypes = new Set(['Ai']);
const bidirectionalSharedTypes = new Set(['Json', 'TaskBaseState']);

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

function sourceLabel(source: Source): string {
  if (source.kind === 'shared') return 'shared ' + source.name;
  return automationCommands[source.operation] + ' ' + source.side +
    (source.path.length ? ' at ' + source.path.join('.') : '');
}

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
    else if (step === 'member') {
      const member = ((current as any).options as z.ZodType[] | undefined)?.[Number(source.path[++index])];
      if (!member) throw new Error('The registered ' + sourceLabel(source) + ' has no such union member');
      current = member;
    } else if (step === 'option') {
      const kind = source.path[++index];
      const options = (current as any).options as z.ZodType[] | undefined;
      if (!options) throw new Error('The registered ' + sourceLabel(source) + ' has no union');
      const found = options.filter(option => kindOf(option) === kind);
      if (found.length !== 1) {
        throw new Error('The registered ' + sourceLabel(source) + ' has ' + found.length + ' options with kind ' + kind);
      }
      current = found[0]!;
    } else current = object(current).shape[step];
    if (!current) throw new Error('The registered ' + sourceLabel(source) + ' has no ' + source.path.join('.'));
  }
  return current;
}

function discriminantValues(schema: z.ZodType, discriminator: string, at: string): unknown[] {
  const definition = (schema as any)?._zod?.def;
  if (definition?.type === 'union') {
    return (definition.options as z.ZodType[]).flatMap(option => discriminantValues(option, discriminator, at));
  }
  if (definition?.type === 'object') {
    const property = definition.shape?.[discriminator];
    const literal = property?._zod?.def?.values;
    if (Array.isArray(literal) && literal.length) return literal;
    if (Array.isArray(property?.options) && property.options.length) return property.options;
    const entries = property?._zod?.def?.entries;
    if (entries && typeof entries === 'object' && Object.keys(entries).length) return Object.values(entries);
  }
  throw new Error('The discriminated union at ' + at + ' has an option without a ' + discriminator + ' value');
}

function assertUniqueDiscriminants(options: readonly z.ZodType[], discriminator: string, at: string): void {
  const seen = new Set<string>();
  for (const option of options) {
    const values = new Set(discriminantValues(option, discriminator, at).map(value => JSON.stringify(value)));
    for (const key of values) {
      if (seen.has(key)) {
        throw new Error('The discriminated union at ' + at + ' has two options with ' + discriminator + ' ' + key);
      }
      seen.add(key);
    }
  }
}

function kindOf(schema: z.ZodType): string | undefined {
  const definition = (schema as any)?._zod?.def;
  if (definition?.type === 'union') {
    const kinds = new Set((definition.options as z.ZodType[]).map(option => kindOf(option)).filter(Boolean));
    return kinds.size === 1 ? [...kinds][0] : undefined;
  }
  if (definition?.type !== 'object') return undefined;
  const kind = definition.shape?.kind;
  const values = kind?._zod?.def?.values;
  if (Array.isArray(values) && values.length === 1 && typeof values[0] === 'string') return values[0];
  return undefined;
}

const withDoc = <T extends Structure>(node: T, doc: string | undefined): T => {
  if (!doc) return node;
  return { ...node, doc } as T;
};

function optionalIn(schema: z.ZodType, io: 'input' | 'output'): boolean {
  // The values zod uses to decide a JSON Schema property's `required`. A field written `.optional().nullable()` is
  // optional in both directions, while `.default()` is optional in a request and present in an answer.
  const internals = (schema as any)._zod;
  return io === 'input' ? internals?.optin !== undefined : internals?.optout === 'optional';
}

/**
 * Takes the structure out of a registered schema before any public name is applied. A shared name is used only when
 * it is already a public type, its direction matches, and the expanded structure here matches that public type.
 */
function normalizeType(schema: z.ZodType, io: 'input' | 'output', ignoreName: string, at: string,
  field = false): Structure {
  const definition = (schema as any)?._zod?.def;
  if (!definition) throw new Error('The contract schema at ' + at + ' has no definition');

  const registeredName = automationDeclarationTypeName(schema);
  const publicName = emittedSources.get(schema) ?? registeredName;
  if (publicName && publicName !== ignoreName && namedSchemas.has(publicName)) {
    const namedIo = emissionIo.get(publicName);
    if (!bidirectionalSharedTypes.has(publicName) && namedIo !== io) {
      throw new Error('The public type ' + publicName + ' is generated for ' + namedIo + ' answers but used for ' + io + ' at ' + at);
    }
    const target = namedStructures.get(publicName);
    if (!target) throw new Error('Missing public structure for ' + publicName);
    const expanded = normalizeType(schema, io, publicName, at, field);
    if (!structuresEqual(expanded, target)) {
      throw new Error('The public type ' + publicName + ' has a different structure at ' + at);
    }
    return withDoc({ kind: 'named', name: publicName, node: target }, schema.description);
  }

  const build = (node: Structure): Structure => withDoc(node, schema.description);
  if (definition.coerce && definition.type !== 'number') {
    throw new Error('Unsupported ' + String(definition.type) + ' coercion in the contract at ' + at);
  }
  switch (definition.type) {
    case 'optional':
    case 'default':
      if (!field) {
        throw new Error('The contract has ' + definition.type + ' outside an object field at ' + at +
          '; the SDK cannot omit it');
      }
      return withDoc(normalizeType(definition.innerType as z.ZodType, io, ignoreName, at, true), schema.description);
    case 'nullable':
      return build({ kind: 'nullable', inner: normalizeType(definition.innerType as z.ZodType, io, ignoreName, at, field) });
    case 'pipe':
      throw new Error('Unsupported transform, preprocess or pipe in the contract at ' + at +
        '; only the existing number coercion is supported');
    case 'lazy': {
      if (registeredName === 'Json' || ignoreName === 'Json') return build({ kind: 'json' });
      return normalizeType(definition.getter() as z.ZodType, io, ignoreName, at, field);
    }
    case 'string':
    case 'boolean':
    case 'null':
      return build({ kind: definition.type });
    case 'number':
      return build({ kind: 'number' });
    case 'literal': {
      const values = definition.values as unknown[];
      for (const value of values) {
        if (value !== null && typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
          throw new Error('The contract literal at ' + at + ' has a value the SDK cannot express: ' + String(value));
        }
      }
      if (!values.length) throw new Error('The contract literal at ' + at + ' has no value');
      if (values.length === 1) {
        return build({ kind: 'literal', value: values[0] as string | number | boolean | null });
      }
      return build({ kind: 'enum', values: values as (string | number | boolean | null)[] });
    }
    case 'enum': {
      const values = (((schema as any).options ?? Object.values(definition.entries ?? {})) as unknown[])
        .filter(value => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean');
      if (!values.length) throw new Error('The contract enum at ' + at + ' has no scalar value');
      return build({ kind: 'enum', values: values as (string | number | boolean)[] });
    }
    case 'array':
      return build({ kind: 'array', element: normalizeType(element(schema), io, ignoreName, at + '[]', false) });
    case 'record':
      return build({
        kind: 'record',
        key: normalizeType(definition.keyType as z.ZodType, io, ignoreName, at + ' key', false),
        value: normalizeType(definition.valueType as z.ZodType, io, ignoreName, at + ' value', false),
      });
    case 'object': {
      if (definition.catchall && (definition.catchall as any)._zod?.def?.type !== 'never') {
        throw new Error('Unsupported object with extra keys in the contract at ' + at);
      }
      const fields = Object.entries(definition.shape as Record<string, z.ZodType>).map(([key, property]) => ({
        key,
        optional: optionalIn(property, io),
        node: normalizeType(property, io, ignoreName, at + '.' + key, true),
      }));
      return build({ kind: 'object', fields });
    }
    case 'union': {
      const options = definition.options as z.ZodType[] | undefined;
      if (!options?.length) throw new Error('The contract union at ' + at + ' has no options');
      if (typeof definition.discriminator === 'string') {
        assertUniqueDiscriminants(options, definition.discriminator, at);
      }
      return build({ kind: 'union', options: options.map((option, index) =>
        normalizeType(option, io, ignoreName, at + '|' + index, false)) });
    }
    case 'unknown':
    case 'any':
      return build({ kind: 'unknown' });
    case 'never':
      return build({ kind: 'never' });
    default:
      throw new Error('Unsupported contract schema type ' + String(definition.type) + ' at ' + at);
  }
}

function deref(node: Structure): Structure {
  return node.kind === 'named' ? node.node : node;
}

function structuresEqual(left: Structure, right: Structure): boolean {
  const a = deref(left);
  const b = deref(right);
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'json':
    case 'string':
    case 'number':
    case 'boolean':
    case 'null':
    case 'unknown':
    case 'never':
      return true;
    case 'literal':
      return Object.is(a.value, (b as typeof a).value);
    case 'enum': {
      const values = (b as typeof a).values;
      return a.values.length === values.length &&
        a.values.every(value => values.some(candidate => Object.is(candidate, value)));
    }
    case 'array':
      return structuresEqual(a.element, (b as typeof a).element);
    case 'record':
      return structuresEqual(a.key, (b as typeof a).key) && structuresEqual(a.value, (b as typeof a).value);
    case 'object': {
      const fields = (b as typeof a).fields;
      if (a.fields.length !== fields.length) return false;
      return a.fields.every(field => {
        const other = fields.find(candidate => candidate.key === field.key);
        return !!other && other.optional === field.optional && structuresEqual(field.node, other.node);
      });
    }
    case 'union': {
      const options = (b as typeof a).options;
      if (a.options.length !== options.length) return false;
      const remaining = [...options];
      return a.options.every(option => {
        const index = remaining.findIndex(candidate => structuresEqual(option, candidate));
        if (index < 0) return false;
        remaining.splice(index, 1);
        return true;
      });
    }
    case 'nullable':
      return structuresEqual(a.inner, (b as typeof a).inner);
  }
}

function select(node: Structure, rule: FieldRule, at: string): Structure {
  if (rule === true) return node;
  if ('doc' in rule) return withDoc(select(node, rule.rule, at), rule.doc);
  if ('ref' in rule) {
    const target = namedStructures.get(rule.ref);
    const targetRule = namedRules.get(rule.ref);
    if (!target || !targetRule) throw new Error('Unknown generated type reference: ' + rule.ref);
    const atUse = select(node, targetRule, at);
    if (!structuresEqual(atUse, target)) {
      throw new Error('The registered structure at ' + at + ' does not match the public type ' + rule.ref);
    }
    return withDoc({ kind: 'named', name: rule.ref, node: target }, namedDocs.get(rule.ref));
  }

  const base = deref(node);
  switch (base.kind) {
    case 'object': {
      if ('input' in rule) {
        const covered = new Set(Object.entries(rule.input).map(([key, childRule]) =>
          typeof childRule === 'object' && 'from' in childRule ? childRule.from : key));
        for (const field of base.fields) {
          if (covered.has(field.key)) continue;
          if (!field.optional) {
            throw new Error('The SDK would omit a required input field: ' + field.key + ' at ' + at);
          }
        }
        return select(node, { object: rule.input }, at);
      }
      if (!('object' in rule)) throw new Error('The selection at ' + at + ' expects an object');
      const selected: StructureField[] = [];
      for (const [key, childRule] of Object.entries(rule.object)) {
        const sourceKey = typeof childRule === 'object' && 'from' in childRule ? childRule.from : key;
        const innerRule: FieldRule = typeof childRule === 'object' && 'from' in childRule
          ? (childRule.doc ? { doc: childRule.doc, rule: childRule.rule ?? true } : (childRule.rule ?? true))
          : childRule;
        const field = base.fields.find(candidate => candidate.key === sourceKey);
        if (!field) throw new Error('The selected definition has no field: ' + sourceKey + ' at ' + at);
        selected.push({ key, optional: field.optional, node: select(field.node, innerRule, at + '.' + sourceKey) });
      }
      return withDoc({ kind: 'object', fields: selected }, node.doc);
    }
    case 'array':
      if (!('array' in rule)) throw new Error('The selection at ' + at + ' expects an array');
      return withDoc({ kind: 'array', element: select(base.element, rule.array, at + '[]') }, node.doc);
    case 'nullable':
      if ('unwrap' in rule) return withDoc(select(base.inner, rule.unwrap, at), node.doc);
      if ('nullable' in rule) {
        return withDoc({ kind: 'nullable', inner: select(base.inner, rule.nullable, at) }, node.doc);
      }
      throw new Error('The selection at ' + at + ' does not match the nullable structure');
    default:
      throw new Error('The selection at ' + at + ' does not match a ' + base.kind + ' structure');
  }
}

function structureAt(source: Source, io: 'input' | 'output' = 'output'): Structure {
  const at = sourceLabel(source);
  return normalizeType(resolveSource(source), io, '', at);
}

/** Every field of the source object, with one field checked against a public type at its use site. */
function fieldsWithRef(source: Source, key: string, name: string): FieldRule {
  const structure = structureAt(source);
  if (structure.kind !== 'object') throw new Error('The source of ' + name + ' is not an object');
  return { object: Object.fromEntries(structure.fields.map(field => [field.key, field.key === key ? { ref: name } : true])) };
}

function toZod(node: Structure): z.ZodType {
  let schema: z.ZodType;
  switch (node.kind) {
    case 'named': {
      const found = namedSchemas.get(node.name);
      if (!found) throw new Error('Missing generated type: ' + node.name);
      // A use carries the description chosen by the caller: a ref passes the public type's description, while a plain
      // field keeps its own.
      const described = found.describe(node.doc);
      names.set(described, node.name);
      return described;
    }
    case 'json': {
      const base = sharedSchemas.Json!;
      schema = node.doc ? base.describe(node.doc) : base;
      names.set(schema, 'Json');
      return schema;
    }
    case 'string': schema = z.string(); break;
    case 'number': schema = z.number(); break;
    case 'boolean': schema = z.boolean(); break;
    case 'null': schema = z.null(); break;
    case 'literal': schema = z.literal(node.value); break;
    case 'enum': {
      const values = [...node.values];
      schema = values.every(value => typeof value === 'string') && values.length
        ? z.enum(values as [string, ...string[]])
        : z.union(values.map(value => z.literal(value)) as unknown as [z.ZodType, ...z.ZodType[]]);
      break;
    }
    case 'array': schema = z.array(toZod(node.element)); break;
    case 'record': schema = z.record(toZod(node.key) as any, toZod(node.value)); break;
    case 'object': {
      const shape: Record<string, z.ZodType> = {};
      for (const field of node.fields) {
        const child = toZod(field.node);
        shape[field.key] = field.optional ? child.optional() : child;
      }
      schema = z.strictObject(shape as z.ZodRawShape);
      break;
    }
    case 'union': {
      const options = node.options.map(toZod);
      schema = options.length === 1 ? options[0]! : z.union(options as [z.ZodType, ...z.ZodType[]]);
      break;
    }
    case 'nullable': schema = toZod(node.inner).nullable(); break;
    case 'unknown': schema = z.unknown(); break;
    case 'never': schema = z.never(); break;
  }
  return node.doc ? schema.describe(node.doc) : schema;
}

function emit(name: string, source: Source, rule: FieldRule = true,
  options: { io?: 'input' | 'output'; description?: string; shape?: boolean } = {}): z.ZodType {
  const io = options.io ?? 'output';
  const base = resolveSource(source);
  const at = sourceLabel(source);
  const sourceStructure = normalizeType(base, io, name, at);
  const selected = select(sourceStructure, rule, at);
  if (namedSchemas.has(name)) throw new Error('The public type ' + name + ' would be defined twice');
  const target = toZod(withDoc(selected, options.description));
  names.set(target, name);
  // A raw source may use this public name at another place only when the selected structure is the whole source.
  if (source.kind === 'command' && source.side === 'input' && source.path.length === 0 &&
      typeof rule === 'object' && 'input' in rule) {
    const renames: Record<string, string> = {};
    for (const [publicKey, fieldRule] of Object.entries(rule.input)) {
      if (typeof fieldRule === 'object' && 'from' in fieldRule && fieldRule.from !== publicKey) {
        renames[publicKey] = fieldRule.from;
      }
    }
    if (Object.keys(renames).length > 0) inputRenames.set(source.operation, renames);
  }
  if (structuresEqual(selected, sourceStructure) && !emittedSources.has(base)) emittedSources.set(base, name);
  namedStructures.set(name, selected);
  namedRules.set(name, rule);
  namedSchemas.set(name, target);
  namedDocs.set(name, options.description ?? selected.doc);
  emissionIo.set(name, io);
  emissions.push({ name, schema: target, io, shape: options.shape ?? true });
  return target;
}

function identityRule(rule: FieldRule): boolean {
  if (rule === true) return true;
  return 'doc' in rule && identityRule(rule.rule);
}

function emitResult(operation: AutomationOperation, name: string, rule: FieldRule = true): void {
  if (resultNames.has(operation)) throw new Error('The result type of ' + operation + ' would be defined twice');
  emit(name, { kind: 'command', operation, side: 'output', path: [] }, rule);
  resultNames.set(operation, name);
  if (!identityRule(rule)) projectedOperations.add(operation);
}

const typeNameOf = (schema: z.core.$ZodType): string | undefined => names.get(schema as z.ZodType);

function sameType(left: Structure, right: Structure, label: string): void {
  if (!structuresEqual(left, right)) {
    throw new Error('The registered ' + label + ' structures differ; the SDK cannot share one public type.');
  }
}

const commandSource = (operation: AutomationOperation, side: 'input' | 'output', path: readonly string[] = []): Source =>
  ({ kind: 'command', operation, side, path });
const sharedSource = (name: string): Source => ({ kind: 'shared', name });

// The hook accepts the shared result; the direct signal output must be the same structure.
sameType(
  structureAt(commandSource('signal', 'output')),
  normalizeType(automationSignalResultSchema, 'output', '', 'automationSignalResultSchema'),
  'automation/signal result and hook result');

// ---- shared contract schemas ----
const sharedDocs: Record<string, string> = {
  TaskState: 'Task state including `held` (a task\'s current state as recorded on a run).',
};
for (const name of Object.keys(sharedSchemas)) {
  const io = sharedInputTypes.has(name) ? 'input' : 'output';
  emit(name, sharedSource(name), true, {
    io,
    shape: name !== 'Issue' && io === 'output',
    ...(sharedDocs[name] ? { description: sharedDocs[name] } : {}),
  });
}
emitResult('signal', 'AutomationSignalResult');
emitResult('coordinatorGetContext', 'CoordinatorContext');
sameType(structureAt(commandSource('automationOperate', 'output')), namedStructures.get('Json')!, 'automation/operate result and Json');
resultNames.set('automationOperate', 'Json');
emitResult('taskCreate', 'TaskCreateResult');
emitResult('taskRequest', 'TaskRequestResult');
emitResult('taskCreateAndRequest', 'TaskCreateAndRequestResult');
emitResult('taskStop', 'TaskStopResult');
emitResult('taskComment', 'TaskCommentResult');
emitResult('taskAnswer', 'TaskAnswerResult');
emitResult('taskGet', 'TaskGetResult');
emitResult('taskList', 'TaskListResult');
emitResult('runGetById', 'RunGetResult');
emitResult('settingsGet', 'SettingsGetResult');
emitResult('settingsSet', 'SettingsSetResult');

const runStateGet = commandSource('runGet', 'output', ['run', 'state']);
emit('AutomationRunState', runStateGet);

// ---- events (owning command: automation/run/get) ----
// What happened, then the values on their way (config.on.before).
for (const [member, suffix] of [['0', 'Event'], ['1', 'ValueEvent']] as const) {
  const path = ['event', 'unwrap', 'member', member];
  for (const option of (resolveSource(commandSource('runGet', 'output', path)) as any).options as z.ZodType[]) {
    const kind = kindOf(option);
    if (!kind) throw new Error('The registered run event has an option without one kind');
    emit(typeName(kind) + suffix, commandSource('runGet', 'output', [...path, 'option', kind]));
  }
}
emit('AutomationEvent', commandSource('runGet', 'output', ['event', 'unwrap']));

// ---- run and receipt shapes ----
emit('AutomationOperationCode', commandSource('runGet', 'output', ['run', 'operations', 'element', 'code', 'unwrap']));
emit('AutomationRunOperation', commandSource('runGet', 'output', ['run', 'operations', 'element']));
emit('AutomationRun', commandSource('runGet', 'output', ['run']), true,
  { description: 'One run of an automation (`automation run get`).' });
const runSummarySource = commandSource('runList', 'output', ['runs', 'element']);
emit('AutomationRunSummary', runSummarySource, fieldsWithRef(runSummarySource, 'state', 'AutomationRunState'),
  { description: 'One row of `automation run list`: a run without its report, operations and output.' });
emitResult('runList', 'AutomationRunListResult');
emitResult('runGet', 'AutomationRunGetResult');
emitResult('runStop', 'AutomationRunStopResult', {
  object: {
    automation: true,
    run: { doc: 'The run after admission or stop request.', rule: { ref: 'AutomationRun' } },
  },
});

// ---- trigger summary from the saved latest version of the list entry ----
const triggerRule: FieldRule = {
  object: {
    on: {
      doc: 'The triggers of the version, in the order written.',
      rule: { array: { object: {
        event: { doc: 'What the trigger is about.', rule: true },
        before: { doc: 'Whether the automation changes a value on its way (`before`) rather than running after an event.', rule: true },
        where: { doc: 'The `where` the trigger declares, or null.', rule: true },
      } } },
    },
  },
};
const triggerSource = commandSource('list', 'output', ['automations', 'element', 'latest', 'when']);
emit('AutomationTriggerSummary', triggerSource, triggerRule);

// ---- limits from the saved latest version ----
const latestLimits = commandSource('get', 'output', ['automation', 'latest', 'facts', 'limits']);
emit('AutomationLimits', latestLimits, true, { description: 'Execution limits of the saved version.' });

// ---- version summary from the saved latest version ----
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
  projectId: { from: 'under', doc: 'Project ID (for example, P1). Omit to list every automation.' },
}), { io: 'input', shape: false, description: 'Input for automations.list, with an optional project filter.' });
emit('AutomationGetInput', commandSource('get', 'input'), inputRule({
  automationId: { from: 'automation', doc: 'Automation ID (for example, A1).' },
}), { io: 'input', shape: false, description: 'Input for automations.get.' });
emit('AutomationSignalInput', commandSource('signal', 'input'), inputRule({
  automationId: { from: 'automation', doc: 'Automation ID (for example, A1).' },
  data: { doc: `JSON reference data (up to 64 KiB, depth ${AUTOMATION_SIGNAL_DEPTH}). Arrives as \`event.items[].data\`.`, rule: true },
  key: { doc: 'Retry key for this occurrence (1 to 512 characters). Arrives as `event.items[].key`.', rule: true },
}), { io: 'input', shape: false, description: 'Input for automations.signal.' });
emit('AutomationRunListInput', commandSource('runList', 'input'), inputRule({
  automationId: { from: 'automation', doc: 'Only runs of this automation.' },
  taskId: { from: 'task', doc: 'Only live runs triggered by this task.' },
  projectId: { from: 'under', doc: 'Only runs in this project.' },
  limit: { doc: 'Maximum runs (1 to 200). Defaults to 50.', rule: true },
  cursor: { doc: '`nextCursor` of the previous page.', rule: true },
}), { io: 'input', shape: false, description: 'Filters and pagination options for automations.runs.list.' });
emit('AutomationRunGetInput', commandSource('runGet', 'input'), inputRule({
  automationId: { from: 'automation', doc: 'Automation ID (for example, A1).' },
  runNumber: { from: 'number', doc: 'Run number within the automation. A folded skipped run resolves to the run it was folded into.' },
}), { io: 'input', shape: false, description: 'Input for automations.runs.get.' });
emit('AutomationRunStopInput', commandSource('runStop', 'input'), inputRule({
  automationId: { from: 'automation', doc: 'Automation ID (for example, A1).' },
  runNumber: { from: 'number', doc: 'Run number within the automation.' },
  expectedRunVersion: { doc: 'The `version` of the run you read; a run that changed since is refused (`conflict`).', rule: true },
}), { io: 'input', shape: false, description: 'Input for automations.runs.stop.' });
emit('TaskCreateInput', commandSource('taskCreate', 'input'), true, { io: 'input', shape: false });
emit('TaskRequestInput', commandSource('taskRequest', 'input'), true, { io: 'input', shape: false });
emit('TaskCreateAndRequestInput', commandSource('taskCreateAndRequest', 'input'), true, { io: 'input', shape: false });
emit('TaskStopInput', commandSource('taskStop', 'input'), true, { io: 'input', shape: false });
emit('TaskCommentInput', commandSource('taskComment', 'input'), true, { io: 'input', shape: false });
emit('TaskAnswerInput', commandSource('taskAnswer', 'input'), true, { io: 'input', shape: false });
emit('TaskGetInput', commandSource('taskGet', 'input'), true, { io: 'input', shape: false });
emit('TaskListInput', commandSource('taskList', 'input'), true, { io: 'input', shape: false });
emit('RunGetInput', commandSource('runGetById', 'input'), true, { io: 'input', shape: false });
emit('SettingsSetInput', commandSource('settingsSet', 'input'), true, { io: 'input', shape: false });

// ---- selected result wrappers (same command's selected fields) ----
emitResult('list', 'AutomationListResult', { object: { automations: { array: { ref: 'AutomationListEntry' } } } });
emitResult('get', 'AutomationGetResult', { object: { automation: { ref: 'Automation' } } });

for (const operation of Object.keys(automationCommands) as AutomationOperation[]) {
  if (!resultNames.has(operation)) throw new Error('Missing generated result type for ' + operation);
}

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
    '/** Machine-readable failure category for AlpacaworkError. */\n' +
    'export type AlpacaworkErrorCode = ' +
      automationOperationErrorCodes.map(value => JSON.stringify(value)).join(' | ') + ';',
    'export const ALPACAWORK_ERROR_CODES = [' +
      automationOperationErrorCodes.map(value => JSON.stringify(value)).join(', ') +
      '] as const satisfies readonly AlpacaworkErrorCode[];',
  ].join('\n\n');
  const routes = 'export const automationRoutes = {\n' +
    (Object.keys(automationCommands) as AutomationOperation[]).map(operation => {
      const definition = command(operation);
      return '  ' + operation + ': { method: ' + JSON.stringify(definition.method) +
        ', path: ' + JSON.stringify(definition.path) + ' }';
    }).join(',\n') + '\n} as const;';
  const responseShapes = 'export const automationResponseShapes = {\n' +
    (Object.keys(automationCommands) as AutomationOperation[]).map(operation =>
      '  ' + operation + ': ' + JSON.stringify(resultNames.get(operation))).join(',\n') + '\n} as const;';
  const projections = 'export const automationProjections = {\n' +
    (Object.keys(automationCommands) as AutomationOperation[]).filter(operation => projectedOperations.has(operation))
      .map(operation => '  ' + operation + ': ' + JSON.stringify(resultNames.get(operation))).join(',\n') + '\n} as const;';
  const renames = 'export const automationInputRenames = {\n' +
    (Object.keys(automationCommands) as AutomationOperation[]).filter(operation => inputRenames.has(operation))
      .map(operation => '  ' + operation + ': ' + JSON.stringify(inputRenames.get(operation))).join(',\n') + '\n} as const;';
  const hook = [
    'export const automationHookPath = ' + AUTOMATION_HOOK_PATH.toString() + ';',
    'export const automationHookKeyHeader = ' + JSON.stringify(AUTOMATION_HOOK_KEY_HEADER) + ';',
    'export const automationHookKeyMax = ' + AUTOMATION_HOOK_KEY_MAX + ';',
    'export const automationHookStatus = ' + JSON.stringify(AUTOMATION_HOOK_STATUS) + ' as const;',
    'export const automationSignalDepth = ' + AUTOMATION_SIGNAL_DEPTH + ';',
    'export const jsonValueDepth = ' + JSON_VALUE_DEPTH + ';',
  ].join('\n');
  const recovery = [
    'export const recoveryProtocol = ' + RECOVERY_PROTOCOL + ';',
    'export const restoreHeader = ' + JSON.stringify(RESTORE_HEADER) + ';',
    'export const initialRestoreId = ' + JSON.stringify(INITIAL_RESTORE_ID) + ';',
  ].join('\n');
  return header + types + '\n\n' + manual + '\n\n' + 'export const automationShapes = {\n' + shapes + '\n} as const;' +
    '\n\n' + responseShapes + '\n\n' + routes + '\n\n' + projections + '\n\n' + renames + '\n\n' + hook + '\n\n' + recovery + '\n';
}

const output = fileURLToPath(new URL('../src/contract.generated.ts', import.meta.url));
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) writeFileSync(output, render());

export { render };
