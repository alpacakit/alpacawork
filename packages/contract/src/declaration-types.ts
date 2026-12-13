import { z } from 'zod';

/**
 * Renders a Zod schema as a TypeScript type for a generated declaration file. The contract uses the structural JSON
 * Schema vocabulary below; constraints such as byte sizes and cross-field refinements stay in runtime Zod
 * validation rather than being exported as types.
 */
export type DeclarationTypeName = (schema: z.core.$ZodType) => string | undefined;

const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const simpleArrayItem = /^(?:[A-Za-z_$][A-Za-z0-9_$]*)$/;

export const docComment = (text: string | undefined, indent = ''): string => {
  if (!text) return '';
  const clean = text.replaceAll('*/', '* /').replace(/\s+/g, ' ').trim();
  return clean ? indent + '/** ' + clean + ' */\n' : '';
};
const formatKey = (key: string) => identifier.test(key) ? key : JSON.stringify(key);
const indentLines = (text: string, prefix: string) => text.split('\n').map(line => line ? prefix + line : line).join('\n');

/** `task.state_changed` becomes `TaskStateChanged` (the caller appends a suffix such as `Event`). */
export const typeName = (name: string) =>
  name.split(/[._-]/).map(word => word[0]!.toUpperCase() + word.slice(1)).join('');

type SchemaNode = boolean | Record<string, unknown>;
type SchemaObject = Record<string, unknown>;

export function schemaTypes(name: string, contract: z.ZodType, typeNameOf: DeclarationTypeName,
  io: 'input' | 'output' = 'output', exported = true, fieldTypes: Record<string, string> = {}): string {
  const schema = z.toJSONSchema(contract, {
    io,
    unrepresentable: 'any',
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema instanceof z.ZodUndefined) jsonSchema.not = {};
      const refName = typeNameOf(zodSchema);
      if (refName && refName !== name) {
        const description = jsonSchema.description;
        for (const key of Object.keys(jsonSchema)) delete jsonSchema[key];
        if (description) jsonSchema.description = description;
        jsonSchema.$ref = '#named/' + refName;
      }
    },
  });
  const aliases = new Map([['#', name]]);
  let root = schema as SchemaNode;
  const rootDescription = (schema.description ?? contract.description) as string | undefined;
  if (typeof schema.$ref === 'string' && schema.$ref.startsWith('#/$defs/')) {
    const key = schema.$ref.slice('#/$defs/'.length);
    const target = schema.$defs?.[key] as SchemaObject | undefined;
    if (!target) throw new Error('Missing root $defs target for ' + name + ': ' + schema.$ref);
    aliases.set(schema.$ref, name);
    root = target;
  }

  function renderField(key: string, property: SchemaObject, required: boolean, level: number): string {
    const pad = '  '.repeat(level);
    const doc = docComment(property.description as string | undefined, pad);
    const valueType = level === 1 && Object.hasOwn(fieldTypes, key) ? fieldTypes[key]! : type(property, level);
    return doc + pad + formatKey(key) + (required ? ': ' : '?: ') + valueType + ';';
  }

  function renderObject(properties: Record<string, SchemaObject>, requiredList: readonly string[],
    additionalProperties: boolean | SchemaObject, level: number): string {
    const required = new Set(requiredList ?? []);
    const entries = Object.entries(properties ?? {});
    const lines = entries.map(([key, property]) => renderField(key, property, required.has(key), level + 1));
    if (additionalProperties && typeof additionalProperties === 'object') {
      lines.push('  '.repeat(level + 1) + '[key: string]: ' + type(additionalProperties, level + 1) + ';');
    }
    if (!lines.length) return additionalProperties === false ? 'Record<string, never>' : 'Record<string, unknown>';
    if (lines.length === 1 && !lines[0]!.includes('\n') && !lines[0]!.includes('/**')) {
      return '{ ' + lines[0]!.trim().slice(0, -1) + ' }';
    }
    return '{\n' + lines.join('\n') + '\n' + '  '.repeat(level) + '}';
  }

  function type(node: SchemaNode, level = 0): string {
    if (node === false) return 'never';
    if (node === true) return 'unknown';
    if (node.not && typeof node.not === 'object' && Object.keys(node.not).length === 0) return 'never';
    if (typeof node.$ref === 'string') {
      if (node.$ref.startsWith('#named/')) return node.$ref.slice('#named/'.length);
      const alias = aliases.get(node.$ref);
      if (!alias) throw new Error('Unnamed schema reference in ' + name + ': ' + node.$ref);
      return alias;
    }
    if ('const' in node) return JSON.stringify(node.const);
    if (node.enum) return (node.enum as unknown[]).map(value => JSON.stringify(value)).join(' | ') || 'never';
    const alternatives = (node.oneOf ?? node.anyOf) as Record<string, unknown>[] | undefined;
    if (alternatives) {
      const rendered = alternatives.map(branch => type(branch, 0));
      if (rendered.some(part => part.includes('\n'))) {
        const pad = '  '.repeat(level + 1);
        return '\n' + rendered.map(part => pad + '| ' + part.replace(/\n/g, '\n' + pad + '  ')).join('\n');
      }
      return rendered.join(' | ') || 'never';
    }
    if (node.allOf) {
      // A constraint-only allOf branch (a regex or a refinement) adds no type of its own; keep the sibling type.
      const { allOf, ...base } = node;
      const rendered = [type(base, level), ...(allOf as SchemaNode[]).map(part => type(part, level))]
        .filter(part => part !== 'unknown');
      return rendered.length === 0 ? 'unknown' : rendered.length === 1 ? rendered[0]! : rendered.map(part => '(' + part + ')').join(' & ');
    }
    if (Array.isArray(node.type)) return (node.type as string[]).map(tag => type({ ...node, type: tag }, level)).join(' | ');
    switch (node.type) {
      case 'integer': return 'number';
      case 'null':
      case 'number':
      case 'boolean':
      case 'string': return node.type;
      case 'array': {
        const prefix = io === 'input' ? 'readonly ' : '';
        if (node.prefixItems) return prefix + '[' + (node.prefixItems as Record<string, unknown>[]).map(item => type(item, level)).join(', ') + ']';
        const item = type((node.items ?? true) as SchemaNode, level);
        return prefix + (simpleArrayItem.test(item) ? item : '(' + item + ')') + '[]';
      }
      case 'object':
        return renderObject((node.properties ?? {}) as Record<string, SchemaObject>, (node.required ?? []) as string[],
          (node.additionalProperties ?? false) as boolean | SchemaObject, level);
      case undefined: return 'unknown';
      default: throw new Error('Unsupported schema type for ' + name + ': ' + String(node.type));
    }
  }

  return docComment(rootDescription) + (exported ? 'export ' : '') + 'type ' + name + ' = ' + type(root, 0) + ';';
}
