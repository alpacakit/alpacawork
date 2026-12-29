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
  /** Where the program writes comments. */
  comments: readonly SourceLine[],
) => readonly Issue[];
type SourceLine = { path: string; line: number };
type Script = ReturnType<typeof parse>;
type Statement = Script['program']['body'][number];
type Expression = Extract<Statement, { type: 'ExpressionStatement' }>['expression'];
type Anchor = Pick<Statement, 'leadingComments' | 'loc' | 'start'>;
type FunctionNode = Extract<Statement, { type: 'FunctionDeclaration' }> |
  Extract<Expression, { type: 'FunctionExpression' | 'ArrowFunctionExpression' }>;
type AiUse = 'condition.agent.run' | 'run.agent.run' | 'coordinator.run' | 'tasks.request' | 'tasks.createAndRequest';
export type RecordedAiCall = { use: AiUse; purpose: string | null };
export type RecordedAiUses = { named: Record<string, RecordedAiCall[]>; default: RecordedAiCall[] };
type Module = BundleSource & { script: Script; runtimeScript: Script; report: Report };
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

function parseProgram(source: string, typed: boolean, report: Report): Script | null {
  try {
    const script = parse(source, {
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
    return invalid ? null : script;
  } catch (error) {
    const parseError = error as Partial<ParseError>;
    report('source', parseError.loc?.line ?? 1, 'Fix the module syntax');
    return null;
  }
}

function parseScript(file: BundleSource, report: Report): Module | null {
  const typed = /\.m?ts$/.test(file.path);
  const script = parseProgram(file.source, typed, report);
  if (!script) return null;
  let runtimeScript = script;
  if (typed) {
    let stripped: string;
    try { stripped = stripTypeScriptTypes(file.source); }
    catch (error) {
      const location = error instanceof SyntaxError ? /^:(\d+)\n/.exec(error.stack ?? '') : null;
      report('source', location ? Number(location[1]) : 1, 'Use TypeScript syntax that Node.js can erase');
      return null;
    }
    const parsed = parseProgram(stripped, false, report);
    if (!parsed) return null;
    runtimeScript = parsed;
  }
  return { ...file, script, runtimeScript, report };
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

function literalString(node: t.Node | null | undefined): string | null {
  if (t.isStringLiteral(node)) return node.value;
  if (t.isTemplateLiteral(node) && node.expressions.length === 0) {
    const cooked = node.quasis[0]?.value.cooked;
    return typeof cooked === 'string' ? cooked : null;
  }
  return null;
}
type LiteralValue = { kind: 'string'; value: string } | { kind: 'non-string' };
function literalValue(node: t.Node | null | undefined): LiteralValue | null {
  if (!node) return null;
  if (t.isStringLiteral(node)) return { kind: 'string', value: node.value };
  if (t.isTemplateLiteral(node)) {
    if (node.expressions.length) return null;
    const cooked = node.quasis[0]?.value.cooked;
    return typeof cooked === 'string' ? { kind: 'string', value: cooked } : null;
  }
  if (t.isNumericLiteral(node) || t.isBooleanLiteral(node) || t.isNullLiteral(node) ||
      t.isBigIntLiteral(node) || t.isRegExpLiteral(node) || t.isArrayExpression(node) ||
      t.isObjectExpression(node)) return { kind: 'non-string' };
  if (t.isUnaryExpression(node) && ['-', '+', '!', '~'].includes(node.operator) && literalValue(node.argument)) {
    return { kind: 'non-string' };
  }
  return null;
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
type AiOperation = 'agent.run' | 'coordinator.run' | 'tasks.request' | 'tasks.createAndRequest';
const aiOperations = new Set<string>(['agent.run', 'coordinator.run', 'tasks.request', 'tasks.createAndRequest']);

function operationCall(reference: NodePath): { operation: AiOperation; call: t.CallExpression; scope: Scope } | null {
  const groupPath = reference.parentPath;
  const groupNode = groupPath?.node;
  if (!groupPath || !t.isMemberExpression(groupNode) || groupNode.object !== reference.node ||
      groupNode.computed || !t.isIdentifier(groupNode.property)) return null;
  const methodPath = groupPath.parentPath;
  const methodNode = methodPath?.node;
  if (!methodPath || !t.isMemberExpression(methodNode) || methodNode.object !== groupPath.node ||
      methodNode.computed || !t.isIdentifier(methodNode.property)) return null;
  const operation = `${groupNode.property.name}.${methodNode.property.name}`;
  if (!aiOperations.has(operation)) return null;
  const callPath = methodPath.parentPath;
  const callNode = callPath?.node;
  if (!callPath || !t.isCallExpression(callNode) || callNode.callee !== methodPath.node) return null;
  return { operation: operation as AiOperation, call: callNode, scope: callPath.scope };
}

function hasDirectEval(fnPath: NodePath): boolean {
  let found = false;
  fnPath.traverse({
    CallExpression(path) {
      const node = path.node;
      if (found || !t.isCallExpression(node) || !t.isIdentifier(node.callee, { name: 'eval' })) return;
      if (path.scope.getBinding('eval')) return;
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
  const host = declarator.init;
  if (!t.isIdentifier(host) || (host.name !== 'globalThis' && host.name !== 'global')) return false;
  if (binding.scope.getBinding(host.name) !== undefined) return false;
  return declarator.id.properties.some(property =>
    t.isObjectProperty(property) && !property.computed &&
    propertyName(property) === 'fetch' && t.isIdentifier(property.value, { name: 'fetch' }));
}

function callsGlobalFetchIn(callee: t.Node | null | undefined, scope: Scope): boolean {
  if (t.isIdentifier(callee, { name: 'fetch' })) {
    const binding = scope.getBinding('fetch');
    return binding === undefined || fetchAliasFromGlobal(binding);
  }
  if (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) {
    const host = callee.object;
    if (!t.isIdentifier(host) || (host.name !== 'globalThis' && host.name !== 'global')) return false;
    if (memberPropertyName(callee) !== 'fetch') return false;
    return scope.getBinding(host.name) === undefined;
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

/** Calls written as `tasks.comment` on the context or on its destructured `tasks`; other spellings are refused when they run. */
function commentCalls({ path: file, runtimeScript }: Module): SourceLine[] {
  const calls: SourceLine[] = [];
  const inspect = ({ node }: NodePath) => {
    if (!t.isMemberExpression(node) && !t.isOptionalMemberExpression(node)) return;
    const group = node.object;
    const name = t.isIdentifier(group) ? group.name
      : t.isMemberExpression(group) || t.isOptionalMemberExpression(group) ? memberPropertyName(group) : undefined;
    if (name === 'tasks' && memberPropertyName(node) === 'comment') calls.push({ path: file, line: lineOf(node) });
  };
  traverse(runtimeScript as unknown as t.File, { MemberExpression: inspect, OptionalMemberExpression: inspect });
  return calls;
}

type AiCall = { use: AiUse; scope: Scope; /** The last value written for each named field. */ field: (name: string) => t.Node | undefined };

/** The AI calls a function writes on its context, whose input is an object with named fields. */
function aiCalls(module: Module, fn: FunctionNode, phase: 'condition' | 'run'): AiCall[] {
  // Erasing type parameters moves where a function starts, never where its body starts.
  const bodyStart = fn.body.start;
  if (bodyStart === null || bodyStart === undefined) return [];
  let fnPath: NodePath | undefined;
  let params: t.Node[] = [];
  traverse(module.runtimeScript as unknown as t.File, {
    Function(path) {
      if (fnPath) return;
      const node = path.node;
      if (!t.isFunctionDeclaration(node) && !t.isFunctionExpression(node) && !t.isArrowFunctionExpression(node)) return;
      if (node.body.start !== bodyStart) return;
      fnPath = path;
      params = node.params;
    },
  });
  if (!fnPath) return [];
  const param = params[1];
  const contextParam = t.isIdentifier(param) ? param.name
    : t.isAssignmentPattern(param) && t.isIdentifier(param.left) ? param.left.name : null;
  if (contextParam === null) return [];
  const binding = fnPath.scope.getBinding(contextParam);
  if (!binding || binding.constantViolations.length > 0 || hasDirectEval(fnPath)) return [];
  return binding.referencePaths.flatMap((reference): AiCall[] => {
    const found = operationCall(reference);
    if (!found) return [];
    const { operation, call, scope } = found;
    if (operation !== 'agent.run' && phase !== 'run') return [];
    const input = call.arguments[0];
    if (!t.isObjectExpression(input) || !input.properties.every(item => t.isObjectProperty(item) && !item.computed)) return [];
    const fields = new Map((input.properties as t.ObjectProperty[]).map(item => [propertyName(item), item.value]));
    return [{ use: operation === 'agent.run' ? `${phase}.agent.run` : operation, scope, field: name => fields.get(name) }];
  });
}

function recordedAiUses(module: Module, fn: FunctionNode, phase: 'condition' | 'run', report: Report): Array<{ name: string | null; use: AiUse; purpose: string | null }> {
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

  for (const { use, scope, field } of aiCalls(module, fn, phase)) {
    const ai = field('ai'), written = field('purpose');
    const purposeLiteral = literalValue(written);
    let purpose: string | null = null;
    if (purposeLiteral?.kind === 'non-string') {
      purposeIssues.push({ line: lineOf(written), message: 'Write purpose as a string' });
    } else if (purposeLiteral !== null) {
      const parsed = automationAiPurposeSchema.safeParse(purposeLiteral.value);
      if (parsed.success) purpose = parsed.data;
      else purposeIssues.push({ line: lineOf(written), message: parsed.error.issues.map(issue => issue.message).join('; ') });
    }
    const names = aiNames(ai, !use.endsWith('agent.run'));
    if (names.length) {
      for (const name of names) uses.push({ name, use, purpose });
    } else if (ai === undefined || t.isIdentifier(ai, { name: 'undefined' }) && scope.getBinding('undefined') === undefined) {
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
  if (configRead && validateConfig) issues.push(...validateConfig(config, configPath, configLine, [...modules.values()].flatMap(commentCalls)));
  if (issues.length || !run)
    throw new Problem(PROBLEM_CODE.invalidInput, 'Fix the issues in the automation bundle', undefined,
      { reason: { kind: 'validation_error' }, issues });
  const directFetch = [...modules.values()].some(module => callsGlobalFetch(module.runtimeScript as unknown as t.File));
  const sortedCalls = (calls: RecordedAiCall[]) => [...calls].sort((a, b) =>
    a.use === b.use ? compareText(a.purpose ?? '', b.purpose ?? '') : compareText(a.use, b.use));
  const aiUses: RecordedAiUses = {
    named: Object.fromEntries([...namedAiUses].map(([name, calls]) => [name, sortedCalls(calls)])),
    default: sortedCalls(defaultAiUses),
  };
  return { config, configPath, configLine, docs: { run, condition }, parts: [...parts].sort(), directFetch, aiUses };
}

/** What an AI call is told, and what the call is for where it says so. */
export type AiInstruction = { purpose: string | null; text: string };

/**
 * The words a bundle gives to AI, in the order of its calls. Words kept under a name, in another file or in a function
 * that puts values into them are read where they are written; what is known only as it runs stays as its code (`${memo}`).
 */
export function readAiInstructions(files: readonly BundleSource[]): AiInstruction[] {
  const modules = new Map(files.flatMap(file => {
    const module = file.path.endsWith('.json') ? null : parseScript(file, () => {});
    return module ? [[file.path, module] as const] : [];
  }));
  const names = new Map([...modules].map(([path, module]) => [path, moduleNames(module)]));
  const main = modules.get(entry);
  if (!main) return [];

  type Place = { module: Module; /** Whether a name is the module's own, not a parameter or a local value over it. */ own: (name: string) => boolean; /** What is being followed, so that words written in a circle end. */ open: readonly t.Node[] };
  type Found = { node: t.Node; at: Place };
  const everyName = () => true;
  const sourceOf = ({ node, at }: Found) => at.module.source.slice(node.start ?? 0, node.end ?? 0);

  /** Where a value is written, followed through names, fields and functions that only return it. */
  function written({ node, at }: Found): Found {
    if (at.open.includes(node)) return { node, at };
    const inside = { ...at, open: [...at.open, node] };
    if (t.isTSAsExpression(node) || t.isTSSatisfiesExpression(node)) return written({ node: node.expression, at: inside });
    if (t.isIdentifier(node)) {
      if (!at.own(node.name)) return { node, at };
      const found = findBinding(modules, names, at.module, { name: node.name, local: node.name, anchor: at.module.script.program.body[0]! });
      if (!found || found.binding.kind === 'import' || found.binding.kind === 'value' && !(found.binding.constant && found.binding.expression)) return { node, at };
      return written({ node: (found.binding.kind === 'function' ? found.binding.node : found.binding.expression) as t.Node,
        at: { module: found.module, own: everyName, open: inside.open } });
    }
    if (t.isMemberExpression(node)) {
      const owner = written({ node: node.object, at: inside }), name = memberPropertyName(node);
      const value = t.isObjectExpression(owner.node) && owner.node.properties.find(item => t.isObjectProperty(item) && propertyName(item) === name);
      return value && t.isObjectProperty(value) ? written({ node: value.value, at: owner.at }) : { node, at };
    }
    if (t.isCallExpression(node)) {
      const called = written({ node: node.callee, at: inside }), fn = called.node;
      if (!t.isFunctionDeclaration(fn) && !t.isArrowFunctionExpression(fn) && !t.isFunctionExpression(fn)) return { node, at };
      const only = t.isBlockStatement(fn.body) ? fn.body.body.length === 1 ? fn.body.body[0] : undefined : fn.body;
      const returned = t.isReturnStatement(only) ? only.argument : only;
      const params = new Set(fn.params.flatMap(param => Object.keys(t.getBindingIdentifiers(param))));
      // A function that works its words out is shown as it is written.
      return returned && t.isExpression(returned) ? written({ node: returned, at: { ...called.at, own: name => !params.has(name) } }) : called;
    }
    return { node, at };
  }

  /** The words of a value as far as they are written down, or null where it is not text. */
  function words(found: Found): string | null {
    const { node, at } = written(found);
    if (t.isStringLiteral(node)) return node.value;
    if (t.isTemplateLiteral(node)) return node.quasis.map(({ value }, index) => {
      const put = node.expressions[index];
      return (value.cooked ?? value.raw) + (put ? words({ node: put, at }) ?? `\${${sourceOf({ node: put, at })}}` : '');
    }).join('');
    if (t.isBinaryExpression(node, { operator: '+' })) {
      const sides = [node.left, node.right].map(side => words({ node: side, at }) ?? `\${${sourceOf({ node: side, at })}}`);
      return sides.join('');
    }
    return null;
  }

  const told = (['condition', 'run'] as const).flatMap(phase => {
    const exported = names.get(entry)!.exports.find(({ name }) => name === phase);
    const source = exported && findBinding(modules, names, main, exported);
    const fn = source && (source.binding.kind === 'function' ? source.binding.node : source.binding.kind === 'value' ? source.binding.expression : null);
    if (!fn || fn.type !== 'FunctionDeclaration' && fn.type !== 'FunctionExpression' && fn.type !== 'ArrowFunctionExpression') return [];
    return aiCalls(source.module, fn, phase).flatMap(({ scope, field }): AiInstruction[] => {
      let node = field('instruction') ?? field('prompt');
      if (!node) return [];
      const local = (name: string) => { const known = scope.getBinding(name); return known && known.scope.path.node?.type !== 'Program' ? known : null; };
      // Words kept in a value of the function itself.
      const kept = t.isIdentifier(node) ? local(node.name)?.path.node : null;
      if (t.isVariableDeclarator(kept) && t.isIdentifier(kept.id) && kept.init) node = kept.init;
      const found = { node, at: { module: source.module, own: (name: string) => !local(name), open: [] } };
      return [{ purpose: literalString(field('purpose')), text: words(found) ?? sourceOf(written(found)) }];
    });
  });
  return told.filter((each, index) => told.findIndex(({ purpose, text }) => purpose === each.purpose && text === each.text) === index);
}
