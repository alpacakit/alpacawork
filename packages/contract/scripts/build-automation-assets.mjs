import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';
import { z } from 'zod';
import {
  AUTOMATION_DECLARATION_PATHS, automationConfigSchema, automationEvents, automationOperationErrorCodes,
  automationOperations, automationRunResultSchema, automationSdkDocs, automationSdkNamedTypes,
  automationSdkTypeName, automationTriggerResultSchema,
} from '../dist/automation-program.js';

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

const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const simpleArrayItem = /^(?:[A-Za-z_$][A-Za-z0-9_$]*)$/;
const docComment = (text, indent = '') => {
  if (!text) return '';
  const clean = text.replaceAll('*/', '* /').replace(/\s+/g, ' ').trim();
  return clean ? indent + '/** ' + clean + ' */\n' : '';
};
const formatKey = key => identifier.test(key) ? key : JSON.stringify(key);
const indentLines = (text, prefix) => text.split('\n').map(line => line ? prefix + line : line).join('\n');

// The contract uses the structural JSON Schema vocabulary below. Constraints such as byte sizes
// and cross-field refinements are preserved by runtime Zod validation rather than exported as types.
function schemaTypes(name, contract, io = 'output', exported = true) {
  const schema = z.toJSONSchema(contract, {
    io,
    unrepresentable: 'any',
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema instanceof z.ZodUndefined) jsonSchema.not = {};
      const refName = automationSdkTypeName(zodSchema);
      if (refName && refName !== name) {
        const description = jsonSchema.description;
        for (const key of Object.keys(jsonSchema)) delete jsonSchema[key];
        if (description) jsonSchema.description = description;
        jsonSchema.$ref = '#named/' + refName;
      }
    },
  });
  const aliases = new Map([['#', name]]);
  let root = schema;
  const rootDescription = schema.description ?? contract.description;
  if (schema.$ref && schema.$ref.startsWith('#/$defs/')) {
    const key = schema.$ref.slice('#/$defs/'.length);
    const target = schema.$defs?.[key];
    if (!target) throw new Error('Missing root $defs target for ' + name + ': ' + schema.$ref);
    aliases.set(schema.$ref, name);
    root = target;
  }

  function renderField(key, property, required, level) {
    const pad = '  '.repeat(level);
    const doc = docComment(property.description, pad);
    return doc + pad + formatKey(key) + (required ? ': ' : '?: ') + type(property, level) + ';';
  }

  function renderObject(properties, requiredList, additionalProperties, level) {
    const required = new Set(requiredList ?? []);
    const entries = Object.entries(properties ?? {});
    const lines = entries.map(([key, property]) => renderField(key, property, required.has(key), level + 1));
    if (additionalProperties && typeof additionalProperties === 'object') {
      lines.push('  '.repeat(level + 1) + '[key: string]: ' + type(additionalProperties, level + 1) + ';');
    }
    if (!lines.length) return additionalProperties === false ? 'Record<string, never>' : 'Record<string, unknown>';
    if (lines.length === 1 && !lines[0].includes('\n') && !lines[0].includes('/**')) {
      return '{ ' + lines[0].trim().slice(0, -1) + ' }';
    }
    return '{\n' + lines.join('\n') + '\n' + '  '.repeat(level) + '}';
  }

  function factorCommonObjectUnion(branches, level) {
    if (branches.length < 2 || !branches.every(branch => branch && typeof branch === 'object' && branch.type === 'object' && branch.properties)) {
      return null;
    }
    const first = branches[0];
    const sharedKeys = Object.keys(first.properties).filter(key => {
      const baseProp = first.properties[key];
      const baseReq = Boolean(first.required?.includes(key));
      const baseRendered = renderField(key, baseProp, baseReq, level + 1);
      return branches.slice(1).every(branch =>
        Object.hasOwn(branch.properties, key) &&
        Boolean(branch.required?.includes(key)) === baseReq &&
        renderField(key, branch.properties[key], baseReq, level + 1) === baseRendered,
      );
    });
    if (sharedKeys.length < 3) return null;
    const commonProps = Object.fromEntries(sharedKeys.map(key => [key, first.properties[key]]));
    const commonReq = sharedKeys.filter(key => first.required?.includes(key));
    const diffs = branches.map(branch => {
      const restKeys = Object.keys(branch.properties).filter(key => !sharedKeys.includes(key));
      const restProps = Object.fromEntries(restKeys.map(key => [key, branch.properties[key]]));
      const restReq = restKeys.filter(key => branch.required?.includes(key));
      return renderObject(restProps, restReq, branch.additionalProperties, 0);
    });
    const commonText = renderObject(commonProps, commonReq, false, level);
    const unionPad = '  '.repeat(level + 1);
    const body = diffs.map(diff => unionPad + '| ' + diff.replace(/\n/g, '\n' + unionPad + '  ')).join('\n');
    return commonText + ' & (\n' + body + '\n' + '  '.repeat(level) + ')';
  }

  function type(node, level = 0) {
    if (node === false || (node.not && Object.keys(node.not).length === 0)) return 'never';
    if (node === true) return 'unknown';
    if (node.$ref) {
      if (node.$ref.startsWith('#named/')) return node.$ref.slice('#named/'.length);
      const alias = aliases.get(node.$ref);
      if (!alias) throw new Error('Unnamed schema reference in ' + name + ': ' + node.$ref);
      return alias;
    }
    if ('const' in node) return JSON.stringify(node.const);
    if (node.enum) return node.enum.map(value => JSON.stringify(value)).join(' | ') || 'never';
    const alternatives = node.oneOf ?? node.anyOf;
    if (alternatives) {
      const factored = factorCommonObjectUnion(alternatives, level);
      if (factored) return factored;
      const rendered = alternatives.map(branch => type(branch, 0));
      if (rendered.some(part => part.includes('\n'))) {
        const pad = '  '.repeat(level + 1);
        return '\n' + rendered.map(part => pad + '| ' + part.replace(/\n/g, '\n' + pad + '  ')).join('\n');
      }
      return rendered.join(' | ') || 'never';
    }
    if (node.allOf) return node.allOf.map(part => '(' + type(part, level) + ')').join(' & ');
    if (Array.isArray(node.type)) return node.type.map(tag => type({ ...node, type: tag }, level)).join(' | ');
    switch (node.type) {
      case 'integer': return 'number';
      case 'null':
      case 'number':
      case 'boolean':
      case 'string': return node.type;
      case 'array': {
        const prefix = io === 'input' ? 'readonly ' : '';
        if (node.prefixItems) return prefix + '[' + node.prefixItems.map(item => type(item, level)).join(', ') + ']';
        const item = type(node.items ?? true, level);
        return prefix + (simpleArrayItem.test(item) ? item : '(' + item + ')') + '[]';
      }
      case 'object':
        return renderObject(node.properties, node.required, node.additionalProperties, level);
      case undefined: return 'unknown';
      default: throw new Error('Unsupported schema type for ' + name + ': ' + String(node.type));
    }
  }

  return docComment(rootDescription) + (exported ? 'export ' : '') + 'type ' + name + ' = ' + type(root, 0) + ';';
}

const typeName = name => name.split(/[._-]/).map(word => word[0].toUpperCase() + word.slice(1)).join('');

function hasNoInput(contract) {
  const schema = z.toJSONSchema(contract, { io: 'input', unrepresentable: 'any' });
  return schema.type === 'object' && schema.additionalProperties === false && Object.keys(schema.properties ?? {}).length === 0;
}

function methods(phase) {
  const members = new Map([['z', docComment(automationSdkDocs.sdk.z, '  ') + '  readonly z: typeof z;']]);
  const groups = new Map();
  for (const [name, operation] of Object.entries(automationOperations)) {
    if (operation.phase !== 'both' && operation.phase !== phase) continue;
    const split = name.split('.');
    const method = split.at(-1);
    const input = typeName(name) + 'Input';
    const output = typeName(name) + 'Output';
    const indent = split.length === 1 ? '  ' : '    ';
    const doc = docComment(operation.description, indent);
    let signature;
    if (name === 'ai.ask') {
      const base = 'Named<Omit<' + input + ', "schema">, C>';
      signature =
        indent + method + '(input: ' + base + ' & { schema?: undefined }): Promise<string>;\n' +
        doc + indent + method + '<S extends z.ZodType>(input: ' + base + ' & { schema: S }): Promise<z.output<S>>;';
    } else if (hasNoInput(operation.input)) {
      signature = indent + method + '(): Promise<' + output + '>;';
    } else {
      const optional = name === 'tasks.list';
      signature = indent + method + '(input' + (optional ? '?' : '') + ': Named<' + input + ', C>): Promise<' + output + '>;';
    }
    if (split.length === 1) members.set(name, doc + signature);
    else {
      const group = groups.get(split[0]) ?? [];
      group.push(doc + signature);
      groups.set(split[0], group);
    }
  }
  const groupDocs = automationSdkDocs.sdk.groups[phase];
  for (const [name, group] of groups) {
    members.set(name, docComment(groupDocs[name], '  ') + '  readonly ' + name + ': {\n' + group.join('\n') + '\n  };');
  }
  return [...members.values()].join('\n');
}

function renderInterface(header, doc, fields) {
  const body = Object.entries(fields).map(([key, [fieldType, fieldDoc]]) =>
    docComment(fieldDoc, '  ') + '  ' + key + ': ' + fieldType + ';',
  ).join('\n');
  return docComment(doc) + 'export interface ' + header + ' {\n' + body + '\n}';
}

function sdkDeclaration() {
  const events = Object.entries(automationEvents);
  const operations = Object.entries(automationOperations);
  const body = [
    'import { z } from "alpacawork-zod/classic/index";',
    // Give satisfies a literal-preserving string context without changing what strings are valid.
    'type DeclaredName = "" | (string & Record<never, never>);',
    ...automationSdkNamedTypes.map(({ name, schema, io }) => schemaTypes(name, schema, io)),
    schemaTypes('Config', automationConfigSchema, 'input'),
    ...events.map(([name, row]) => schemaTypes(typeName(name) + 'Event', row.event)),
    docComment(automationSdkDocs.AutomationEvent) + 'export type AutomationEvent = ' +
      events.map(([name]) => typeName(name) + 'Event').join(' | ') + ';',
    schemaTypes('TriggerResult', automationTriggerResultSchema, 'input'),
    schemaTypes('RunResult', automationRunResultSchema, 'input'),
    ...operations.flatMap(([name, operation]) => [
      ...(hasNoInput(operation.input) ? [] : [schemaTypes(typeName(name) + 'Input', operation.input, 'input')]),
      schemaTypes(typeName(name) + 'Output', operation.output),
    ]),
    docComment(automationSdkDocs.AutomationOperation) + 'export type AutomationOperation = ' +
      operations.map(([name]) => JSON.stringify(name)).join(' | ') + ';',
    docComment(automationSdkDocs.AutomationErrorCode) + 'export type AutomationErrorCode = ' +
      automationOperationErrorCodes.map(code => JSON.stringify(code)).join(' | ') + ';',
    renderInterface('AlpacaworkError extends Error', automationSdkDocs.AlpacaworkError.description, {
      'readonly code': ['AutomationErrorCode', automationSdkDocs.AlpacaworkError.fields.code],
      'readonly operation': ['AutomationOperation', automationSdkDocs.AlpacaworkError.fields.operation],
    }),
    'type AiName<C extends Config> = Config extends C ? string : C extends { uses: { ai: infer A } } ? Extract<keyof A, string> : never;',
    'type DestinationName<C extends Config> = Config extends C ? string : C extends { uses: { send: readonly (infer N)[] } } ? N : never;',
    'type Named<T, C extends Config> = { [K in keyof T]: K extends "ai" ? AiName<C> : K extends "to" ? DestinationName<C> : T[K] };',
    'type EventFor<C extends Config> = Extract<AutomationEvent, { kind: C["on"]["event"] }>;',
    docComment(automationSdkDocs.TriggerSdk) + 'export interface TriggerSdk<C extends Config = Config> {\n' +
      methods('trigger') + '\n}',
    docComment(automationSdkDocs.RunSdk) + 'export interface RunSdk<C extends Config = Config> {\n' +
      methods('run') + '\n}',
    renderInterface('TriggerInput<C extends Config = Config>', automationSdkDocs.TriggerInput.description, {
      event: ['EventFor<C>', automationSdkDocs.TriggerInput.fields.event],
      sdk: ['TriggerSdk<C>', automationSdkDocs.TriggerInput.fields.sdk],
      signal: ['AbortSignal', automationSdkDocs.TriggerInput.fields.signal],
      preview: ['boolean', automationSdkDocs.TriggerInput.fields.preview],
    }),
    renderInterface('RunInput<C extends Config = Config>', automationSdkDocs.RunInput.description, {
      event: ['EventFor<C>', automationSdkDocs.RunInput.fields.event],
      context: ['Json', automationSdkDocs.RunInput.fields.context],
      sdk: ['RunSdk<C>', automationSdkDocs.RunInput.fields.sdk],
      signal: ['AbortSignal', automationSdkDocs.RunInput.fields.signal],
      preview: ['boolean', automationSdkDocs.RunInput.fields.preview],
    }),
  ].map(block => indentLines(block, '  ')).join('\n\n');
  return ('declare module "alpacawork" {\n' + body + '\n}\n').replace(/[ \t]+$/gm, '');
}

const root = new URL('../automation-examples/', import.meta.url);
const examples = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(({ name }) => {
  const folder = new URL(name + '/', root);
  return { name, files: readdirSync(folder).sort().map(path => ({ path, source: readFileSync(new URL(path, folder), 'utf8') })) };
});
const [sdkPath, zodPath] = AUTOMATION_DECLARATION_PATHS;
const declarations = [
  { path: sdkPath, source: '/// <reference path="./' + zodPath + '" />\n' +
    '// Generated from the alpacawork automation contract.\n' + sdkDeclaration() },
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
