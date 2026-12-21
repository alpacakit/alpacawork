import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';
import { z } from 'zod';
import {
  AUTOMATION_DECLARATION_PATHS, automationConfigSchema, automationDeclarationDocs, automationDeclarationNamedTypes,
  automationDeclarationTypeName, automationEvents, automationOperationErrorCodes, automationOperations,
  automationRunResultSchema, automationConditionResultSchema, isNoInputAutomationOperation,
} from '../dist/automation-program.js';
import { docComment, schemaTypes as renderSchemaTypes, typeName } from '../dist/declaration-types.js';

// Put Zod's public declaration graph in private ambient modules. Type-only imports from the
// generated SDK then resolve in an empty project without borrowing the author's node_modules.
function bundledZod() {
  const root = new URL('./', import.meta.resolve('zod/v4'));
  const notice = readFileSync(new URL('../LICENSE', root), 'utf8');
  const modules = new Map();
  const pending = ['classic/index'];
  for (const path of pending) {
    const name = 'alpacawork-zod/' + path;
    if (modules.has(name)) continue;
    const source = readFileSync(new URL(path + '.d.ts', root), 'utf8')
      .replace(/^(export )?declare /gm, (_, exported) => exported ?? '')
      .replace(/(['"])(\.{1,2}\/[^'"]+\.js)\1/g, (_, quote, specifier) => {
        const child = posix.normalize(posix.join(posix.dirname(path), specifier)).slice(0, -3);
        if (child.startsWith('../')) throw new Error('Zod declaration outside v4: ' + specifier);
        pending.push(child);
        return quote + 'alpacawork-zod/' + child + quote;
      });
    modules.set(name, 'declare module ' + JSON.stringify(name) + ' {\n' + source + '\n}');
  }
  return '/* Bundled Zod declarations\n' + notice.replaceAll('*/', '* /') + '\n*/\n' + [...modules.values()].join('\n\n');
}

const indentLines = (text, prefix) => text.split('\n').map(line => line ? prefix + line : line).join('\n');
// The automation program declaration uses the automation contract's registered type names.
const schemaTypes = (name, contract, io, exported, fieldTypes) =>
  renderSchemaTypes(name, contract, automationDeclarationTypeName, io, exported, fieldTypes);

function isInputOptional(contract) {
  const schema = z.toJSONSchema(contract, { io: 'input', unrepresentable: 'any' });
  return schema.type === 'object' && !(schema.required?.length);
}

function contextMembers(phase, extraFields) {
  const members = new Map([['z', docComment(automationDeclarationDocs.context.z, '  ') + '  readonly z: typeof z;']]);
  const groups = new Map();
  for (const [name, operation] of Object.entries(automationOperations)) {
    if (operation.phase !== 'both' && operation.phase !== phase) continue;
    const split = name.split('.');
    if (split.length < 2) throw new Error('Automation operations must use group.method form: ' + name);
    const method = split.pop();
    let node = groups;
    for (const group of split) {
      let entry = node.get(group);
      if (!entry) { entry = { children: new Map() }; node.set(group, entry); }
      node = entry.children;
    }
    node.set(method, { name, method, operation });
  }
  const groupDocs = automationDeclarationDocs.context.groups[phase];
  const signature = (name, method, operation, indent) => {
    if (operation.phase !== 'both' && operation.phase !== phase) return null;
    const input = typeName(name) + 'Input';
    const output = typeName(name) + 'Output';
    const doc = docComment(operation.description, indent);
    if (name === 'agent.run') {
      const base = 'Named<Omit<' + input + ', "schema">, C>';
      return doc + indent + method + '(input: ' + base + ' & { schema?: undefined }, options?: OperationOptions): Promise<{ reply: string; runId: string }>;\n' +
        doc + indent + method + '<S extends z.ZodType>(input: ' + base + ' & { schema: S }, options?: OperationOptions): Promise<{ reply: z.output<S>; runId: string }>;\n' +
        doc + indent + method + '(input: Named<' + input + ', C>, options?: OperationOptions): Promise<' + output + '>;';
    }
    if (isNoInputAutomationOperation(name)) return doc + indent + method + '(options?: OperationOptions): Promise<' + output + '>;';
    if (name === 'tasks.wait') return doc + indent + method + '(input: Named<' + input + ', C>, options: WaitOptions): Promise<' + output + '>;';
    const optional = isInputOptional(operation.input);
    return doc + indent + method + '(input' + (optional ? '?' : '') + ': Named<' + input + ', C>, options?: OperationOptions): Promise<' + output + '>;';
  };
  const render = (node, path, indent) => [...node.entries()].map(([name, item]) => {
    if (item.children) {
      const key = path.concat(name).join('.');
      const doc = groupDocs[key];
      if (typeof doc !== 'string') throw new Error('Missing context group documentation: ' + key);
      return docComment(doc, indent) + indent + 'readonly ' + name + ': {\n' +
        render(item.children, path.concat(name), indent + '  ') + '\n' + indent + '};';
    }
    const rendered = signature(item.name, item.method, item.operation, indent);
    return rendered === null ? null : rendered;
  }).filter(line => line !== null).join('\n');
  for (const [name, item] of groups) {
    const doc = groupDocs[name];
    if (typeof doc !== 'string') throw new Error('Missing context group documentation: ' + name);
    const body = render(item.children, [name], '    ');
    if (!body) continue;
    members.set(name, docComment(doc, '  ') + '  readonly ' + name + ': {\n' + body + '\n  };');
  }
  for (const [key, [fieldType, fieldDoc]] of Object.entries(extraFields)) {
    members.set(key, docComment(fieldDoc, '  ') + '  readonly ' + key + ': ' + fieldType + ';');
  }
  return [...members.values()].join('\n');
}

function renderInterface(header, doc, fields) {
  const body = Object.entries(fields).map(([key, [fieldType, fieldDoc]]) =>
    docComment(fieldDoc, '  ') + '  ' + key + ': ' + fieldType + ';',
  ).join('\n');
  return docComment(doc) + 'export interface ' + header + ' {\n' + body + '\n}';
}

function programDeclaration() {
  const events = Object.entries(automationEvents);
  const operations = Object.entries(automationOperations);
  const body = [
    'import { z } from "alpacawork-zod/classic/index";',
    // Give satisfies a literal-preserving string context without changing what strings are valid.
    'type DeclaredName = "" | (string & Record<never, never>);',
    ...automationDeclarationNamedTypes.map(({ name, schema, io }) => schemaTypes(name, schema, io)),
    schemaTypes('Config', automationConfigSchema, 'input'),
    ...events.map(([name, row]) => schemaTypes(typeName(name) + 'Event', row.event)),
    docComment(automationDeclarationDocs.AutomationEvent) + 'export type AutomationEvent = ' +
      events.map(([name]) => typeName(name) + 'Event').join(' | ') + ';',
    schemaTypes('ConditionResult', automationConditionResultSchema, 'input'),
    schemaTypes('RunResult', automationRunResultSchema, 'input'),
    ...operations.flatMap(([name, operation]) => [
      ...(isNoInputAutomationOperation(name) ? [] : [schemaTypes(typeName(name) + 'Input', operation.input, 'input', true,
        name === 'agent.run' ? { schema: 'z.ZodType' } : undefined)]),
      schemaTypes(typeName(name) + 'Output', operation.output),
    ]),
    docComment(automationDeclarationDocs.AutomationOperation) + 'export type AutomationOperation = ' +
      operations.map(([name]) => JSON.stringify(name)).join(' | ') + ';',
    docComment(automationDeclarationDocs.AutomationErrorCode) + 'export type AutomationErrorCode = ' +
      automationOperationErrorCodes.map(code => JSON.stringify(code)).join(' | ') + ';',
    renderInterface('AlpacaworkError extends Error', automationDeclarationDocs.AlpacaworkError.description, {
      'readonly code': ['AutomationErrorCode', automationDeclarationDocs.AlpacaworkError.fields.code],
      'readonly operation': ['AutomationOperation', automationDeclarationDocs.AlpacaworkError.fields.operation],
      'readonly opId': ['string | null', automationDeclarationDocs.AlpacaworkError.fields.opId],
      'readonly detail': ['Json | null', automationDeclarationDocs.AlpacaworkError.fields.detail],
    }),
    renderInterface('OperationOptions', automationDeclarationDocs.OperationOptions.description, {
      'timeoutMs?': ['number', automationDeclarationDocs.OperationOptions.fields.timeoutMs],
      'abortSignal?': ['AbortSignal', automationDeclarationDocs.OperationOptions.fields.abortSignal],
    }),
    renderInterface('WaitOptions', automationDeclarationDocs.WaitOptions.description, {
      'timeoutMs': ['number', automationDeclarationDocs.WaitOptions.fields.timeoutMs],
      'abortSignal?': ['AbortSignal', automationDeclarationDocs.WaitOptions.fields.abortSignal],
    }),
    'type AiName<C extends Config> = Config extends C ? string : C extends { uses: { ai: infer A } } ? Extract<keyof A, string> : never;',
    'type NamedAi<V, C extends Config> = V extends readonly string[] ? readonly AiName<C>[] : V extends string ? AiName<C> : V;',
    'type DestinationName<C extends Config> = Config extends C ? string : C extends { uses: { destinations: readonly (infer N)[] } } ? N : never;',
    'type Named<T, C extends Config> = { [K in keyof T]: K extends "ai" ? NamedAi<T[K], C> : K extends "to" ? DestinationName<C> : T[K] };',
    docComment(automationDeclarationDocs.EventFor) +
      'export type EventFor<C extends Config = Config> = Extract<AutomationEvent, { kind: C["on"]["event"] }>;',
    docComment(automationDeclarationDocs.ConditionContext) + 'export interface ConditionContext<C extends Config = Config> {\n' +
      contextMembers('condition', {
        abortSignal: ['AbortSignal', automationDeclarationDocs.context.conditionFields.abortSignal],
        preview: ['boolean', automationDeclarationDocs.context.conditionFields.preview],
      }) + '\n}',
    docComment(automationDeclarationDocs.RunContext) + 'export interface RunContext<C extends Config = Config> {\n' +
      contextMembers('run', {
        conditionData: ['Json', automationDeclarationDocs.context.runFields.conditionData],
        abortSignal: ['AbortSignal', automationDeclarationDocs.context.runFields.abortSignal],
        preview: ['boolean', automationDeclarationDocs.context.runFields.preview],
        automationId: ['string | null', automationDeclarationDocs.context.runFields.automationId],
        runNumber: ['number | null', automationDeclarationDocs.context.runFields.runNumber],
      }) + '\n}',
    docComment(automationDeclarationDocs.ConditionHandler) +
      'export type ConditionHandler<C extends Config = Config> = (event: EventFor<C>, context: ConditionContext<C>) => ConditionResult | Promise<ConditionResult>;',
    docComment(automationDeclarationDocs.RunHandler) +
      'export type RunHandler<C extends Config = Config> = (event: EventFor<C>, context: RunContext<C>) => RunResult | Promise<RunResult>;',
  ].map(block => indentLines(block, '  ')).join('\n\n');
  return ('declare module "alpacawork" {\n' + body + '\n}\n').replace(/[ \t]+$/gm, '');
}

const root = new URL('../automation-examples/', import.meta.url);
const examples = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(({ name }) => {
  const folder = new URL(name + '/', root);
  return { name, files: readdirSync(folder).sort().map(path => ({ path, source: readFileSync(new URL(path, folder), 'utf8') })) };
});
const [declarationPath, zodPath] = AUTOMATION_DECLARATION_PATHS;
const declarations = [
  { path: declarationPath, source: '/// <reference path="./' + zodPath + '" />\n' +
    '// Generated from the alpacawork automation contract.\n' + programDeclaration() },
  { path: zodPath, source: bundledZod() + '\n' },
];
writeFileSync(new URL('../dist/automation-program-assets.js', import.meta.url),
  'export const automationDeclarations = ' + JSON.stringify(declarations) + ';\n' +
  'export const automationExamples = ' + JSON.stringify(examples) + ';\n' +
  'export const instructionLessonsProgram = ' + JSON.stringify(readFileSync(new URL('../automation-builtins/instruction-lessons/main.ts', import.meta.url), 'utf8')) + ';\n');
writeFileSync(new URL('../dist/automation-program-assets.d.ts', import.meta.url),
  'export declare const automationDeclarations: import("./automation-program.js").AutomationDeclarations;\n' +
  'export declare const automationExamples: readonly {name: string; files: readonly {path: string; source: string}[]}[];\n' +
  'export declare const instructionLessonsProgram: string;\n');
