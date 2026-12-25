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

/** `tasks.get` becomes `TasksGet` (the caller appends a suffix such as `Event`). */
export const typeName = (name: string) =>
  name.split(/[._-]/).map(word => word[0]!.toUpperCase() + word.slice(1)).join('');

type SchemaNode = boolean | Record<string, unknown>;
type SchemaObject = Record<string, unknown>;

/** The branches of a union, with the branches of a union inside it in their place. */
const alternativesOf = (node: SchemaObject): SchemaObject[] | undefined =>
  ((node.oneOf ?? node.anyOf) as SchemaObject[] | undefined)?.flatMap(branch => alternativesOf(branch) ?? [branch]);

/** A structural answer shape: which object keys are required, where null is allowed, and the array/union nesting. */
export type DeclarationShape =
  | true
  | { readonly ref: string }
  | { readonly type: 'string' | 'number' | 'boolean' | 'null' }
  | { readonly type: 'array'; readonly items: DeclarationShape }
  | { readonly type: 'record'; readonly values: DeclarationShape }
  | { readonly type: 'object'; readonly required: readonly string[]; readonly properties: Readonly<Record<string, DeclarationShape>> }
  | { readonly type: 'union'; readonly options: readonly DeclarationShape[] }
  | { readonly type: 'all'; readonly parts: readonly DeclarationShape[] }
  | { readonly type: 'enum'; readonly values: readonly unknown[] }
  | { readonly type: 'const'; readonly value: unknown }
  | { readonly type: 'never' };

function jsonSchema(name: string, contract: z.ZodType, typeNameOf: DeclarationTypeName,
  io: 'input' | 'output'): Record<string, unknown> {
  if (name === 'Json' && typeNameOf(contract) === 'Json') {
    const description = contract.description;
    return {
      ...(description ? { description } : {}),
      anyOf: [
        { type: 'string' },
        { type: 'number' },
        { type: 'boolean' },
        { type: 'null' },
        { type: 'array', items: { $ref: '#' } },
        { type: 'object', propertyNames: { type: 'string' }, additionalProperties: { $ref: '#' } },
      ],
    };
  }
  return z.toJSONSchema(contract, {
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
  }) as Record<string, unknown>;
}

export function schemaTypes(name: string, contract: z.ZodType, typeNameOf: DeclarationTypeName,
  io: 'input' | 'output' = 'output', exported = true, fieldTypes: Record<string, string> = {}): string {
  const schema = jsonSchema(name, contract, typeNameOf, io);
  const aliases = new Map([['#', name]]);
  let root = schema as SchemaNode;
  const rootDescription = (schema.description ?? contract.description) as string | undefined;
  if (typeof schema.$ref === 'string' && schema.$ref.startsWith('#/$defs/')) {
    const key = schema.$ref.slice('#/$defs/'.length);
    const defs = (schema.$defs ?? {}) as Record<string, SchemaObject>;
    const target = defs[key];
    if (!target) throw new Error('Missing root $defs target for ' + name + ': ' + schema.$ref);
    aliases.set(schema.$ref, name);
    root = target;
  }

  function renderField(key: string, property: SchemaObject, required: boolean, level: number): string {
    const pad = '  '.repeat(level);
    const doc = docComment(property.description as string | undefined, pad);
    const valueType = level === 1 && Object.hasOwn(fieldTypes, key) ? fieldTypes[key]! : type(property, level);
    const renderedType = !required && io === 'input' ? valueType + ' | undefined' : valueType;
    return doc + pad + formatKey(key) + (required ? ':' : '?:') + (renderedType.startsWith('\n') ? '' : ' ') + renderedType + ';';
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
    const alternatives = alternativesOf(node);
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

  const rendered = type(root, 0);
  return docComment(rootDescription) + (exported ? 'export ' : '') + 'type ' + name + ' =' + (rendered.startsWith('\n') ? '' : ' ') + rendered + ';';
}

/**
 * The same JSON Schema used for a generated type, reduced to the checks the SDK can make without a schema library:
 * required object keys, null, arrays, unions, enums and simple primitives. `Json` is accepted as any JSON value.
 */
export function schemaShape(name: string, contract: z.ZodType, typeNameOf: DeclarationTypeName): DeclarationShape {
  if (name === 'Json') return true;
  const schema = jsonSchema(name, contract, typeNameOf, 'output');
  const defs = (schema.$defs ?? {}) as Record<string, SchemaNode>;
  let root: SchemaNode = schema as SchemaNode;
  if (typeof schema.$ref === 'string' && schema.$ref.startsWith('#/$defs/')) {
    const target = defs[schema.$ref.slice('#/$defs/'.length)];
    if (!target) throw new Error('Missing root $defs target for ' + name + ': ' + schema.$ref);
    root = target;
  }

  function resolve(node: SchemaNode, seen: ReadonlySet<string>): SchemaNode {
    if (node === true || node === false) return node;
    if (typeof node.$ref !== 'string') return node;
    if (node.$ref.startsWith('#named/')) {
      const ref = node.$ref.slice('#named/'.length);
      return ref === 'Json' ? true : { $ref: '#named/' + ref };
    }
    if (node.$ref.startsWith('#/$defs/')) {
      const key = node.$ref.slice('#/$defs/'.length);
      if (seen.has(key)) throw new Error('Recursive JSON Schema definition in ' + name + ': ' + key);
      const target = defs[key];
      if (!target) throw new Error('Missing $defs target in ' + name + ': ' + key);
      return resolve(target, new Set([...seen, key]));
    }
    throw new Error('Unsupported schema reference in ' + name + ': ' + node.$ref);
  }

  function hasShapeKeywords(node: SchemaObject): boolean {
    return ['$ref', 'const', 'enum', 'oneOf', 'anyOf', 'allOf', 'type', 'properties', 'items', 'not']
      .some(key => key in node);
  }

  function shape(node: SchemaNode, seen: ReadonlySet<string>): DeclarationShape {
    if (node === true) {
      throw new Error('Cannot derive an answer shape in ' + name + ': an untyped node would accept any answer');
    }
    if (node === false) return { type: 'never' };
    if (typeof node.$ref === 'string') {
      if (node.$ref.startsWith('#named/')) {
        const ref = node.$ref.slice('#named/'.length);
        return ref === 'Json' ? true : { ref };
      }
      return shape(resolve(node, seen), seen);
    }
    if (node.not && typeof node.not === 'object' && Object.keys(node.not).length === 0) return { type: 'never' };
    if ('const' in node) return { type: 'const', value: node.const };
    if (node.enum) return { type: 'enum', values: node.enum as unknown[] };
    const anyOf = (node.oneOf ?? node.anyOf) as SchemaNode[] | undefined;
    if (anyOf) return { type: 'union', options: anyOf.map(option => shape(option, seen)) };
    if (node.allOf) {
      const { allOf, ...base } = node;
      // A constraint-only branch (a regex or refinement) adds no shape of its own; keep only branches with a type.
      const parts = [
        ...(hasShapeKeywords(base) ? [shape(base, seen)] : []),
        ...(allOf as SchemaObject[]).filter(hasShapeKeywords).map(part => shape(part, seen)),
      ];
      if (!parts.length) throw new Error('Cannot derive an answer shape in ' + name + ': allOf has no type');
      return parts.length === 1 ? parts[0]! : { type: 'all', parts };
    }
    if (Array.isArray(node.type)) {
      return { type: 'union', options: (node.type as string[]).map(tag => shape({ ...node, type: tag }, seen)) };
    }
    switch (node.type) {
      case 'string':
      case 'number':
      case 'boolean':
      case 'null':
        return { type: node.type };
      case 'integer':
        return { type: 'number' };
      case 'array': {
        if (node.prefixItems) {
          throw new Error('Tuple answer shapes are not checked yet in ' + name + '; declare an object instead');
        }
        return { type: 'array', items: shape((node.items ?? true) as SchemaNode, seen) };
      }
      case 'object': {
        const properties = (node.properties ?? {}) as Record<string, SchemaNode>;
        if (!Object.keys(properties).length && node.additionalProperties && typeof node.additionalProperties === 'object') {
          return { type: 'record', values: shape(node.additionalProperties as SchemaNode, seen) };
        }
        const shapeProperties: Record<string, DeclarationShape> = {};
        for (const [key, property] of Object.entries(properties)) shapeProperties[key] = shape(property, seen);
        return { type: 'object', required: (node.required ?? []) as string[], properties: shapeProperties };
      }
      case undefined: {
        if (node.properties) return shape({ ...node, type: 'object' }, seen);
        if (node.items) return shape({ ...node, type: 'array' }, seen);
        // An untyped node would otherwise become a wildcard that accepts any answer. Only Json may do that.
        throw new Error('Cannot derive an answer shape in ' + name + ': the contract schema has no type (' +
          Object.keys(node).join(', ') + ')');
      }
      default:
        throw new Error('Unsupported schema type in ' + name + ': ' + String(node.type));
    }
  }

  return shape(root, new Set());
}
