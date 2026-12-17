/// <reference path="../babel-traverse.d.ts" />
import { isBuiltin, stripTypeScriptTypes } from 'node:module';
import { posix } from 'node:path';
import { parse, type ParseError } from '@babel/parser';
import * as BabelTraverse from '@babel/traverse';
import type { Binding as TraverseBinding, NodePath, Scope } from '@babel/traverse';
import * as t from '@babel/types';
import { Problem, PROBLEM_CODE, type Issue } from '@alpacawork/core';
import { AUTOMATION_BUNDLE_LIMITS, automationAiPurposeSchema, isAutomationBundlePath } from '@alpacawork/contract/automation-program';

export type BundleSource = { path: string; source: string };
export type BundleDoc = {
  summary: string;
  body: string;
  params: { name: string; text: string }[];
  returns: string | null;
  throws: string[];
};
type ConfigPath = readonly PropertyKey[];
type Report = (field: string, line: number, message: string) => void;
type ConfigLine = (path: ConfigPath) => number;
type ValidateConfig = (
  value: unknown,
  file: string,
  line: ConfigLine,
) => readonly Issue[];
type Script = ReturnType<typeof parse>;
type Statement = Script['program']['body'][number];
type Expression = Extract<Statement, { type: 'ExpressionStatement' }>['expression'];
type Anchor = Pick<Statement, 'leadingComments' | 'loc' | 'start'>;
type FunctionNode = Extract<Statement, { type: 'FunctionDeclaration' }> |
  Extract<Expression, { type: 'FunctionExpression' | 'ArrowFunctionExpression' }>;
type AiUse = 'condition.agent.run' | 'run.agent.run' | 'coordinator.run' | 'tasks.request' | 'tasks.createAndRequest';
export type RecordedAiCall = { use: AiUse; purpose: string | null };
export type RecordedAiUses = { named: Record<string, RecordedAiCall[]>; default: RecordedAiCall[] };
type Module = BundleSource & { script: Script; report: Report };
type Binding = { kind: 'value'; expression: Expression | null; constant: boolean; anchor: Anchor }
  | { kind: 'function'; node: Extract<Statement, { type: 'FunctionDeclaration' }>; anchor: Anchor }
  | { kind: 'import'; source: string; name: string; anchor: Anchor };
type Export = { name: string; local: string | null; source?: string; anchor: Anchor };
type Names = { bindings: Map<string, Binding>; exports: Export[]; starExports: Export[] };

const { entry, files: maxFiles, fileBytes, totalBytes } = AUTOMATION_BUNDLE_LIMITS;
type Traverse = typeof BabelTraverse.default;
const traverse: Traverse = (() => {
  const candidate = BabelTraverse.default as unknown;
  return (typeof candidate === 'function' ? candidate : (candidate as { default: Traverse }).default) as Traverse;
})();
const lineOf = (node: { loc?: { start?: { line?: number } | null } | null } | null | undefined) => node?.loc?.start?.line ?? 1;
const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const badPathCharacters = /[\\\x00-\x1f\x7f:%?#]/;
const configField = (path: ConfigPath) => ['config', ...path].map(String).join('.');
const pathKey = (path: ConfigPath) => JSON.stringify(path.map(String));

function relativeImport(source: string, from: string): string | null {
  if ((!source.startsWith('./') && !source.startsWith('../')) || badPathCharacters.test(source)) return null;
  const resolved = posix.normalize(posix.join(posix.dirname(from), source));
  return isAutomationBundlePath(resolved) ? resolved : null;
}

function parseScript(file: BundleSource, report: Report): Module | null {
  const typed = /\.m?ts$/.test(file.path);
  try {
    const script = parse(file.source, {
      sourceType: 'module',
      plugins: typed ? ['typescript'] : [],
      createImportExpressions: true,
      errorRecovery: true,
    });
    let invalid = false;
    for (const error of script.errors ?? []) {
      report('source', error.loc.line, 'Fix the module syntax');
      invalid = true;
    }
    if (typed && !script.errors?.length) {
      try { stripTypeScriptTypes(file.source); }
      catch (error) {
        const location = error instanceof SyntaxError ? /^:(\d+)\n/.exec(error.stack ?? '') : null;
        report('source', location ? Number(location[1]) : 1, 'Use TypeScript syntax that Node.js can erase');
        invalid = true;
      }
    }
    return invalid ? null : { ...file, script, report };
  } catch (error) {
    const parseError = error as Partial<ParseError>;
    report('source', parseError.loc?.line ?? 1, 'Fix the module syntax');
    return null;
  }
}

function validateImports(module: Module, paths: ReadonlySet<string>, parts: Set<string>): void {
  const check = (source: string | undefined, line: number, typeOnly = false) => {
    if (source === 'alpacawork' && typeOnly) return;
    if (source?.startsWith('node:') && isBuiltin(source)) {
      if (!typeOnly) parts.add(source);
      return;
    }
    const path = source === undefined ? null : relativeImport(source, module.path);
    if (path === null) {
      module.report('import', line, 'Use a bundled relative path with an extension or a node: built-in');
    } else if (!paths.has(path)) {
      module.report('import', line, 'Add the referenced file to the bundle or correct the relative path');
    }
  };

  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== 'object' || value === null || !('type' in value)) return;
    const node = value as {
      type: string; loc?: Anchor['loc'];
      source?: { type: string; value?: string; expressions?: unknown[]; quasis?: { value: { cooked: string | null } }[] } | null;
      importKind?: string; exportKind?: string;
      argument?: { type: string; value?: string };
    };

    switch (node.type) {
      case 'ImportDeclaration':
      case 'ExportNamedDeclaration':
      case 'ExportAllDeclaration': {
        if (!node.source) break;
        // A declaration with only inline type specifiers is still a runtime side-effect import after stripping.
        check(node.source.value, lineOf(node), node.importKind === 'type' || node.exportKind === 'type');
        break;
      }
      case 'ImportExpression': {
        const source = node.source?.type === 'StringLiteral' ? node.source.value
          : node.source?.type === 'TemplateLiteral' && node.source.expressions?.length === 0
            ? node.source.quasis?.[0]?.value.cooked ?? undefined : undefined;
        check(source, lineOf(node));
        break;
      }
      case 'TSImportType':
        check(node.argument?.value, lineOf(node), true);
        break;
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(module.script.program);
}

const named = (node: { name: string } | { value: string }) => 'name' in node ? node.name : node.value;

function moduleNames(module: Module): Names {
  const bindings = new Map<string, Binding>(), exports: Export[] = [], starExports: Export[] = [];
  for (const node of module.script.program.body) {
    if (node.type === 'ImportDeclaration' && node.importKind !== 'type') {
      for (const specifier of node.specifiers) {
        if (specifier.type === 'ImportSpecifier' && specifier.importKind !== 'type')
          bindings.set(specifier.local.name, { kind: 'import', source: node.source.value, name: named(specifier.imported), anchor: node });
        else if (specifier.type === 'ImportDefaultSpecifier')
          bindings.set(specifier.local.name, { kind: 'import', source: node.source.value, name: 'default', anchor: node });
      }
      continue;
    }
    if (node.type === 'ExportAllDeclaration' && node.exportKind !== 'type') {
      starExports.push({ name: '*', local: null, source: node.source.value, anchor: node });
      continue;
    }
    if (node.type === 'ExportNamedDeclaration' && node.exportKind !== 'type') {
      for (const specifier of node.specifiers) {
        if (specifier.type === 'ExportSpecifier' && specifier.exportKind !== 'type')
          exports.push({ name: named(specifier.exported), local: named(specifier.local), source: node.source?.value, anchor: node });
        else if (specifier.type === 'ExportNamespaceSpecifier')
          exports.push({ name: named(specifier.exported), local: null, source: node.source?.value, anchor: node });
      }
    }
    const direct = node.type === 'ExportNamedDeclaration' && node.exportKind !== 'type';
    const declaration = node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration' ? node.declaration : node;
    if (declaration?.type === 'FunctionDeclaration' && declaration.id && !declaration.generator) {
      const local = declaration.id.name;
      bindings.set(local, { kind: 'function', node: declaration, anchor: node });
      if (direct) exports.push({ name: local, local, anchor: node });
      if (node.type === 'ExportDefaultDeclaration') exports.push({ name: 'default', local, anchor: node });
    } else if (declaration?.type === 'VariableDeclaration') {
      for (const item of declaration.declarations) {
        const name = item.id.type === 'Identifier' ? item.id.name : null;
        if (name !== null) bindings.set(name, { kind: 'value', expression: item.init ?? null,
          constant: declaration.kind === 'const', anchor: node });
        if (direct) exports.push({ name: name ?? '(destructured export)', local: name, anchor: node });
      }
    } else if (direct && declaration) {
      const name = 'id' in declaration && declaration.id?.type === 'Identifier' ? declaration.id.name : '(export)';
      exports.push({ name, local: name, anchor: node });
    } else if (node.type === 'ExportDefaultDeclaration') {
      const local = declaration?.type === 'Identifier' ? declaration.name : 'default';
      if (declaration?.type === 'FunctionDeclaration' && !declaration.generator)
        bindings.set(local, { kind: 'function', node: declaration, anchor: node });
      else if (declaration?.type === 'FunctionExpression' || declaration?.type === 'ArrowFunctionExpression')
        bindings.set(local, { kind: 'value', expression: declaration, constant: true, anchor: node });
      exports.push({ name: 'default', local, anchor: node });
    }
  }
  return { bindings, exports, starExports };
}

type Location = { module: Module; binding: Binding };
function findBinding(modules: ReadonlyMap<string, Module>, names: ReadonlyMap<string, Names>,
  module: Module, exported: Export, visited = new Set<string>()): Location | null {
  const { local } = exported;
  if (local === null) return null;
  const key = `${module.path}\0${exported.name}`;
  if (visited.has(key)) return null;
  visited.add(key);
  const localBinding = exported.source === undefined ? names.get(module.path)?.bindings.get(local) : undefined;
  if (localBinding && localBinding.kind !== 'import') return { module, binding: localBinding };
  const target = exported.source ?? (localBinding?.kind === 'import' ? localBinding.source : null);
  const targetName = localBinding?.kind === 'import' ? localBinding.name : local;
  const path = target === null ? null : relativeImport(target, module.path);
  if (path === null) return null;
  const targetModule = modules.get(path), targetNames = names.get(path);
  const next = targetNames?.exports.find(item => item.name === targetName);
  if (targetModule && next) return findBinding(modules, names, targetModule, next, visited);
  if (!targetModule || targetName === 'default') return null;
  let match: Location | null = null;
  for (const star of targetNames?.starExports ?? []) {
    const binding = findBinding(modules, names, targetModule, { ...star, name: targetName, local: targetName }, new Set(visited));
    if (!binding) continue;
    if (match && match.binding !== binding.binding) return null;
    match = binding;
  }
  return match;
}

function readConfig(node: Expression | null, path: ConfigPath, report: Report, lines: Map<string, number>): unknown {
  const line = lineOf(node);
  lines.set(pathKey(path), line);
  switch (node?.type) {
    case 'TSSatisfiesExpression':
      return readConfig(node.expression, path, report, lines);
    case 'NullLiteral':
      return null;
    case 'BooleanLiteral':
    case 'StringLiteral':
      return node.value;
    case 'NumericLiteral':
      if (Number.isFinite(node.value)) return node.value;
      break;
    case 'UnaryExpression':
      if (node.operator === '-' && node.argument.type === 'NumericLiteral' && Number.isFinite(node.argument.value)) return -node.argument.value;
      break;
    case 'ArrayExpression':
      return node.elements.map((item, index) => {
        const field = [...path, index];
        if (item && item.type !== 'SpreadElement') return readConfig(item, field, report, lines);
        report(configField(field), item ? lineOf(item) : line, 'Replace the spread or empty slot with a literal value');
        return undefined;
      });
    case 'ObjectExpression': {
      const entries = new Map<string, unknown>();
      for (const item of node.properties) {
        if (item.type !== 'ObjectProperty' || item.computed || item.shorthand) {
          report(configField(path), lineOf(item), 'Write a named field with a literal value');
          continue;
        }
        const key = item.key.type === 'Identifier' ? item.key.name
          : item.key.type === 'StringLiteral' || item.key.type === 'NumericLiteral' ? String(item.key.value) : null;
        if (key === null || key === '__proto__' || item.value.type === 'AssignmentPattern' || item.value.type === 'ArrayPattern' ||
            item.value.type === 'ObjectPattern' || item.value.type === 'RestElement' || item.value.type === 'VoidPattern') {
          report(configField(path), lineOf(item), 'Write a named field with a literal value');
          continue;
        }
        const field = [...path, key];
        if (entries.has(key)) report(configField(field), lineOf(item), 'Keep one value for each field');
        entries.set(key, readConfig(item.value, field, report, lines));
      }
      return Object.fromEntries(entries);
    }
  }
  report(configField(path), line, 'Use a literal value or satisfies with a literal value');
  return undefined;
}

function readDoc(module: Module, anchor: Anchor, name: string): BundleDoc | null {
  const comment = anchor.leadingComments?.at(-1), line = lineOf(anchor);
  if (comment?.type !== 'CommentBlock' || !comment.value.startsWith('*') ||
      module.source.slice(comment.end ?? 0, anchor.start ?? 0).trim() !== '') {
    module.report(name, line, 'Add a JSDoc summary directly before this function');
    return null;
  }
  const lines = comment.value.slice(1).split(/\r?\n/).map(value => value.replace(/^\s*\* ?/, '').trimEnd());
  while (lines[0]?.trim() === '') lines.shift();
  const summary = lines.shift()?.trim() ?? '';
  if (!summary || summary.startsWith('@') || [...summary].length > 80)
    module.report(name, lineOf(comment), 'Write a JSDoc summary of 1 to 80 characters');

  const body: string[] = [], tags: { kind: string; lines: string[] }[] = [];
  for (const text of lines) {
    const tag = /^\s*@(\w+)(?:\s+(.*))?$/.exec(text);
    if (tag) tags.push({ kind: tag[1]!, lines: [tag[2] ?? ''] });
    else (tags.at(-1)?.lines ?? body).push(text);
  }
  const doc: BundleDoc = { summary, body: body.join('\n').trim(), params: [], returns: null, throws: [] };
  for (const { kind, lines: content } of tags) {
    const text = content.join('\n').trim();
    if (kind === 'param') {
      const param = /^(?:\{[^}]+\}\s+)?(\S+)(?:[\t ]+-)?\s*([\s\S]*)$/.exec(text);
      if (param) doc.params.push({ name: param[1]!, text: param[2]!.trim() });
      else module.report(name, lineOf(comment), 'Write a parameter name after @param');
    } else if (kind === 'returns' && doc.returns === null) doc.returns = text;
    else if (kind === 'throws') doc.throws.push(text);
    else module.report(name, lineOf(comment), 'Use only @param, one @returns, and @throws in JSDoc');
  }
  return doc;
}

const erasedExpressions = new Set(['TSAsExpression', 'TSNonNullExpression', 'TSTypeAssertion',
  'TSSatisfiesExpression', 'TSInstantiationExpression', 'ParenthesizedExpression']);
function sourceValue(node: t.Node | null | undefined): t.Node | null | undefined {
  let current = node;
  while (current && erasedExpressions.has(current.type)) {
    const inner = (current as { expression?: t.Node | null }).expression;
    if (!inner) break;
    current = inner;
  }
  return current;
}
function literalString(node: t.Node | null | undefined): string | null {
  const value = sourceValue(node);
  if (t.isStringLiteral(value)) return value.value;
  if (t.isTemplateLiteral(value) && value.expressions.length === 0) {
    const cooked = value.quasis[0]?.value.cooked;
    return typeof cooked === 'string' ? cooked : null;
  }
  return null;
}
function literalValue(node: t.Node | null | undefined): { value: unknown } | null {
  const value = sourceValue(node);
  if (!value) return null;
  if (t.isStringLiteral(value)) return { value: value.value };
  if (t.isTemplateLiteral(value)) {
    if (value.expressions.length) return null;
    const cooked = value.quasis[0]?.value.cooked;
    return typeof cooked === 'string' ? { value: cooked } : null;
  }
  if (t.isNumericLiteral(value) || t.isBooleanLiteral(value)) return { value: value.value };
  if (t.isNullLiteral(value)) return { value: null };
  if (t.isBigIntLiteral(value)) return { value: BigInt(value.value) };
  if (t.isRegExpLiteral(value)) return { value: new RegExp(value.pattern, value.flags) };
  if (t.isArrayExpression(value)) return { value: [] };
  if (t.isObjectExpression(value)) return { value: {} };
  if (t.isUnaryExpression(value) && ['-', '+', '!', '~'].includes(value.operator)) {
    const argument = literalValue(value.argument);
    if (!argument) return null;
    if (value.operator === '!') return { value: !argument.value };
    if (value.operator === '~') return { value: ~Number(argument.value) };
    if (value.operator === '-') return { value: typeof argument.value === 'bigint' ? -argument.value : -Number(argument.value) };
    return { value: Number(argument.value) };
  }
  return null;
}
type WriteTarget = 'assignment' | 'update' | 'for';
function writeAt(reference: NodePath): WriteTarget | null {
  let current = climbErased(reference);
  for (;;) {
    const parent = current.parentPath;
    const node = parent?.node;
    if (!parent || !node) return null;
    if (t.isAssignmentExpression(node) && node.left === current.node) return 'assignment';
    if (t.isUpdateExpression(node) && node.argument === current.node) return 'update';
    if ((t.isForInStatement(node) || t.isForOfStatement(node)) && node.left === current.node) return 'for';
    if ((t.isArrayPattern(node) && node.elements.some(element => element === current.node)) ||
        (t.isObjectProperty(node) && node.value === current.node) ||
        (t.isObjectPattern(node) && node.properties.some(property => property === current.node)) ||
        (t.isRestElement(node) && node.argument === current.node) ||
        (t.isAssignmentPattern(node) && node.left === current.node)) {
      current = parent;
      continue;
    }
    return null;
  }
}
function typeOnlyBinding(binding: TraverseBinding): boolean {
  const path = binding.path;
  const node = path.node;
  if (t.isImportSpecifier(node) || t.isImportDefaultSpecifier(node) || t.isImportNamespaceSpecifier(node)) {
    if (t.isImportSpecifier(node) && node.importKind === 'type') return true;
    const declaration = path.parentPath?.node;
    return t.isImportDeclaration(declaration) && declaration.importKind === 'type';
  }
  if (t.isTSDeclareFunction(node) || t.isTSInterfaceDeclaration(node) || t.isTSTypeAliasDeclaration(node)) return true;
  if ((node as { declare?: boolean }).declare === true) return true;
  if (t.isVariableDeclarator(node)) {
    const declaration = path.parentPath?.node;
    return t.isVariableDeclaration(declaration) && declaration.declare === true;
  }
  return false;
}
function runtimeBinding(scope: Scope, name: string): TraverseBinding | undefined {
  let current: Scope | null | undefined = scope;
  let previousNode: t.Node | null | undefined;
  while (current) {
    const binding = current.getOwnBinding(name);
    if (binding && !typeOnlyBinding(binding)) {
      if (!(previousNode && t.isPattern(previousNode) && binding.kind !== 'param' && binding.kind !== 'local')) return binding;
    }
    previousNode = current.path.node;
    current = current.parent;
  }
  return undefined;
}
function propertyName(node: t.ObjectProperty): string | undefined {
  if (node.computed) return undefined;
  if (t.isIdentifier(node.key)) return node.key.name;
  if (t.isStringLiteral(node.key)) return node.key.value;
  return undefined;
}
function memberPropertyName(node: t.MemberExpression | t.OptionalMemberExpression): string | undefined {
  if (node.computed) return t.isStringLiteral(node.property) ? node.property.value : undefined;
  return t.isIdentifier(node.property) ? node.property.name : undefined;
}
function climbErased(path: NodePath): NodePath {
  let current = path;
  for (;;) {
    const parent = current.parentPath;
    const parentNode = parent?.node;
    if (!parent || !parentNode || !erasedExpressions.has(parentNode.type)) return current;
    if ((parentNode as { expression?: t.Node | null }).expression !== current.node) return current;
    current = parent;
  }
}

type AiOperation = 'agent.run' | 'coordinator.run' | 'tasks.request' | 'tasks.createAndRequest';
const aiOperations = new Set<string>(['agent.run', 'coordinator.run', 'tasks.request', 'tasks.createAndRequest']);

function operationCall(reference: NodePath): { operation: AiOperation; call: t.CallExpression; scope: Scope } | null {
  const receiver = climbErased(reference);
  const groupPath = receiver.parentPath;
  const groupNode = groupPath?.node;
  if (!groupPath || !t.isMemberExpression(groupNode) || groupNode.object !== receiver.node ||
      groupNode.computed || !t.isIdentifier(groupNode.property)) return null;
  const afterGroup = climbErased(groupPath);
  const methodPath = afterGroup.parentPath;
  const methodNode = methodPath?.node;
  if (!methodPath || !t.isMemberExpression(methodNode) || methodNode.object !== afterGroup.node ||
      methodNode.computed || !t.isIdentifier(methodNode.property)) return null;
  const operation = `${groupNode.property.name}.${methodNode.property.name}`;
  if (!aiOperations.has(operation)) return null;
  const afterMethod = climbErased(methodPath);
  const callPath = afterMethod.parentPath;
  const callNode = callPath?.node;
  if (!callPath || !t.isCallExpression(callNode) || callNode.callee !== afterMethod.node) return null;
  return { operation: operation as AiOperation, call: callNode, scope: callPath.scope };
}

function hasDirectEval(fnPath: NodePath): boolean {
  let found = false;
  fnPath.traverse({
    CallExpression(path) {
      const node = path.node;
      if (found || !t.isCallExpression(node) || !t.isIdentifier(sourceValue(node.callee), { name: 'eval' })) return;
      if (runtimeBinding(path.scope, 'eval')) return;
      found = true;
    },
  });
  return found;
}

function fetchAliasFromGlobal(binding: TraverseBinding): boolean {
  if (binding.kind !== 'const') return false;
  const declarator = binding.path.node;
  if (!t.isVariableDeclarator(declarator) || !t.isObjectPattern(declarator.id)) return false;
  const declaration = binding.path.parentPath?.node;
  if (!t.isVariableDeclaration(declaration, { kind: 'const' })) return false;
  const host = sourceValue(declarator.init);
  if (!t.isIdentifier(host) || (host.name !== 'globalThis' && host.name !== 'global')) return false;
  if (runtimeBinding(binding.scope, host.name) !== undefined) return false;
  return declarator.id.properties.some(property =>
    t.isObjectProperty(property) && !property.computed &&
    propertyName(property) === 'fetch' && t.isIdentifier(property.value, { name: 'fetch' }));
}

function callsGlobalFetchIn(calleeNode: t.Node | null | undefined, scope: Scope): boolean {
  const callee = sourceValue(calleeNode);
  if (t.isIdentifier(callee, { name: 'fetch' })) {
    const binding = runtimeBinding(scope, 'fetch');
    return binding === undefined || fetchAliasFromGlobal(binding);
  }
  if (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) {
    const host = sourceValue(callee.object);
    if (!t.isIdentifier(host) || (host.name !== 'globalThis' && host.name !== 'global')) return false;
    if (memberPropertyName(callee) !== 'fetch') return false;
    return runtimeBinding(scope, host.name) === undefined;
  }
  return false;
}

function callsGlobalFetch(ast: t.File): boolean {
  let called = false;
  const inspect = (path: NodePath) => {
    if (called) return;
    const node = path.node;
    if (!t.isCallExpression(node) && !t.isOptionalCallExpression(node)) return;
    if (callsGlobalFetchIn(node.callee, path.scope)) called = true;
  };
  traverse(ast, { CallExpression: inspect, OptionalCallExpression: inspect });
  return called;
}

function recordedAiUses(module: Module, fn: FunctionNode, phase: 'condition' | 'run', report: Report): Array<{ name: string | null; use: AiUse; purpose: string | null }> {
  const params = t.isIdentifier(fn.params[0], { name: 'this' }) ? fn.params.slice(1) : fn.params;
  const param = params[1];
  const contextParam = t.isIdentifier(param) ? param.name
    : t.isAssignmentPattern(param) && t.isIdentifier(param.left) ? param.left.name : null;
  if (contextParam === null) return [];
  let fnPath: NodePath | undefined;
  traverse(module.script as unknown as t.File, {
    Function(path) {
      if (!fnPath && path.node === (fn as unknown as t.Node)) fnPath = path;
    },
  });
  if (!fnPath) return [];
  const binding = runtimeBinding(fnPath.scope, contextParam);
  if (!binding || binding.constantViolations.length > 0 || binding.referencePaths.some(reference => writeAt(reference) !== null) ||
      hasDirectEval(fnPath)) return [];
  const uses: Array<{ name: string | null; use: AiUse; purpose: string | null }> = [];
  const purposeIssues: Array<{ line: number; message: string }> = [];

  function aiNames(node: t.Node | null | undefined, allowArray: boolean): string[] {
    const single = literalString(node);
    if (single !== null) return [single];
    if (allowArray && t.isArrayExpression(node)) {
      const names: string[] = [];
      for (const item of node.elements) {
        const name = literalString(item);
        if (name !== null) names.push(name);
      }
      return names;
    }
    return [];
  }

  for (const reference of binding.referencePaths) {
    const found = operationCall(reference);
    if (!found) continue;
    const { operation, call, scope } = found;
    if (!(operation === 'agent.run' || phase === 'run' &&
        (operation === 'coordinator.run' || operation === 'tasks.request' || operation === 'tasks.createAndRequest'))) continue;
    const input = sourceValue(call.arguments[0]);
    if (!t.isObjectExpression(input) || !input.properties.every(item => t.isObjectProperty(item) && !item.computed)) continue;
    const keys = [...input.properties as t.ObjectProperty[]].reverse();
    const ai = sourceValue(keys.find(item => propertyName(item) === 'ai')?.value);
    const purposeProperty = keys.find(item => propertyName(item) === 'purpose');
    const purposeLiteral = literalValue(purposeProperty?.value);
    let purpose: string | null = null;
    if (purposeLiteral !== null) {
      const parsed = automationAiPurposeSchema.safeParse(purposeLiteral.value);
      if (parsed.success) purpose = parsed.data;
      else purposeIssues.push({ line: lineOf(purposeProperty), message: parsed.error.issues.map(issue => issue.message).join('; ') });
    }
    const use: AiUse = operation === 'agent.run' ? `${phase}.agent.run` : operation;
    const names = aiNames(ai, operation !== 'agent.run');
    if (names.length) {
      for (const name of names) uses.push({ name, use, purpose });
    } else if (ai === undefined || t.isIdentifier(ai, { name: 'undefined' }) && runtimeBinding(scope, 'undefined') === undefined) {
      uses.push({ name: null, use, purpose });
    }
  }
  for (const { line, message } of purposeIssues) report('purpose', line, message);
  return uses;
}

/** Validate saved source without importing or executing user code. */
export function analyzeAutomationBundle(files: readonly BundleSource[], validateConfig?: ValidateConfig) {
  const namedAiUses = new Map<string, RecordedAiCall[]>();
  const defaultAiUses: RecordedAiCall[] = [];
  const issues: Issue[] = [], modules = new Map<string, Module>(), paths = new Set<string>(), parts = new Set<string>();
  const report = (path: string): Report => (field, line, message) => {
    issues.push({ path: field ? `${path}:${field}` : path, code: 'invalid_value', message, params: { line } });
  };
  if (files.length > maxFiles) report('files')('', 1, `Keep at most ${maxFiles} source files`);
  let bytes = 0;
  for (const file of files.slice(0, maxFiles)) {
    const inFile = report(file.path);
    const encoded = Buffer.from(file.source, 'utf8');
    bytes += encoded.length;
    if (!isAutomationBundlePath(file.path)) {
      inFile('', 1, 'Use a relative source path and a supported extension');
      continue;
    }
    if (paths.has(file.path)) {
      inFile('', 1, 'Use each source file path once');
      continue;
    }
    paths.add(file.path);
    const utf8 = encoded.toString('utf8') === file.source;
    if (encoded.length > fileBytes) inFile('source', 1, 'Keep this file within the per-file bundle limit');
    if (!utf8) inFile('source', 1, 'Save this file as valid UTF-8');
    if (encoded.length > fileBytes || !utf8) continue;
    if (file.path.endsWith('.json')) {
      const source = file.source.replace(/^\uFEFF/, '');
      try { JSON.parse(source); }
      catch (error) {
        const location = error instanceof SyntaxError ? /\bposition (\d+)/.exec(error.message) : null;
        const line = location ? source.slice(0, Number(location[1])).split(/\r\n|[\r\n]/).length : 1;
        inFile('source', line, 'Write valid JSON');
      }
    } else {
      const parsed = parseScript(file, inFile);
      if (parsed) modules.set(file.path, parsed);
    }
  }
  if (bytes > totalBytes) report('files')('', 1, 'Keep the bundle within the total byte limit');
  for (const module of modules.values()) validateImports(module, paths, parts);

  const main = modules.get(entry), lines = new Map<string, number>();
  let config: unknown, run: BundleDoc | null = null, condition: BundleDoc | null = null;
  let configPath: string = entry, configStart = 1, configRead = false;
  if (!paths.has(entry)) report(entry)('', 1, 'Add main.ts as the bundle entry');
  if (main) {
    const names = new Map([...modules].map(([path, module]) => [path, moduleNames(module)]));
    const moduleNamesAtMain = names.get(entry)!;
    for (const item of moduleNamesAtMain.starExports)
      main.report('exports', lineOf(item.anchor), 'Export config, condition and run by name');
    for (const item of moduleNamesAtMain.exports) {
      if (item.name !== 'config' && item.name !== 'run' && item.name !== 'condition')
        main.report('exports', lineOf(item.anchor), 'Export only config, condition and run from main.ts');
    }
    for (const name of ['config', 'condition', 'run'] as const) {
      const item = moduleNamesAtMain.exports.find(candidate => candidate.name === name);
      if (!item) {
        if (name !== 'condition') main.report(name, 1, `Export ${name} from main.ts`);
        continue;
      }
      const source = findBinding(modules, names, main, item);
      if (name === 'config') {
        if (source?.binding.kind === 'value' && source.binding.constant && source.binding.expression) {
          configPath = source.module.path;
          configStart = lineOf(source.binding.expression);
          const previousIssues = issues.length;
          config = readConfig(source.binding.expression, [], source.module.report, lines);
          configRead = issues.length === previousIssues;
        } else main.report(name, lineOf(item.anchor), 'Export config as a const initialized with a literal value');
        continue;
      }
      const binding = source?.binding;
      const expression = binding?.kind === 'value' ? binding.expression : null;
      if (!source || !binding || (binding.kind !== 'function' && expression?.type !== 'ArrowFunctionExpression' &&
        !(expression?.type === 'FunctionExpression' && !expression.generator))) {
        main.report(name, lineOf(item.anchor), `Export ${name} as an ordinary function`);
        continue;
      }
      const fn = binding.kind === 'function' ? binding.node : expression as FunctionNode;
      for (const { name: ai, use, purpose } of recordedAiUses(source.module, fn, name, source.module.report)) {
        const target = ai === null ? defaultAiUses : (namedAiUses.get(ai) ?? []);
        if (!target.some(call => call.use === use && call.purpose === purpose)) target.push({ use, purpose });
        if (ai !== null) namedAiUses.set(ai, target);
      }
      const doc = readDoc(source.module, binding.anchor, name);
      if (name === 'run') run = doc;
      else condition = doc;
    }
  }
  const configLine: ConfigLine = path => {
    for (let length = path.length; length >= 0; length--) {
      const line = lines.get(pathKey(path.slice(0, length)));
      if (line !== undefined) return line;
    }
    return configStart;
  };
  if (configRead && validateConfig) issues.push(...validateConfig(config, configPath, configLine));
  if (issues.length || !run)
    throw new Problem(PROBLEM_CODE.invalidInput, 'Fix the issues in the automation bundle', undefined,
      { reason: { kind: 'validation_error' }, issues });
  const directFetch = [...modules.values()].some(module => callsGlobalFetch(module.script as unknown as t.File));
  const sortedCalls = (calls: RecordedAiCall[]) => [...calls].sort((a, b) =>
    a.use === b.use ? compareText(a.purpose ?? '', b.purpose ?? '') : compareText(a.use, b.use));
  const aiUses: RecordedAiUses = {
    named: Object.fromEntries([...namedAiUses].map(([name, calls]) => [name, sortedCalls(calls)])),
    default: sortedCalls(defaultAiUses),
  };
  return { config, configPath, configLine, docs: { run, condition }, parts: [...parts].sort(), directFetch, aiUses };
}
