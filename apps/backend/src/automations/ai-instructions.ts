/// <reference path="../babel-traverse.d.ts" />
import type { Binding, Scope } from '@babel/traverse';
import * as t from '@babel/types';
import { AUTOMATION_BUNDLE_LIMITS } from '@alpacawork/contract/automation-program';
import { aiOperations, findBinding, literalString, moduleNames, parseScript, propertyName, traverse, type BundleSource, type Module } from './bundle-source.js';

/** What an AI call is told, and what the call is for where it says so. */
export type AiInstruction = { purpose: string | null; text: string };

/** What each name stands for in the call being read. */
type Env = ReadonlyMap<Binding, Value>;
/** Something written in the bundle. `part`: the name holds some part of it, and which one is known only as it runs. */
type Value = { node: t.Node; env: Env; part?: true };
type Fn = t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression | t.ObjectMethod;

/** How far one bundle is followed, so that code written in a circle or doubling itself ends. */
const MAX_DEPTH = 400, MAX_STEPS = 50_000;
const COMPARES = new Set(['===', '!==', '==', '!=', '<', '>', '<=', '>=', 'in', 'instanceof']);
const CHANGES_ITS_OBJECT = new Set(['push', 'unshift', 'splice', 'pop', 'shift', 'sort', 'reverse', 'fill', 'copyWithin']);
const nothing: Env = new Map();
const isFn = (node: t.Node): node is Fn => t.isFunctionDeclaration(node) || t.isFunctionExpression(node) ||
  t.isArrowFunctionExpression(node) || t.isObjectMethod(node, { kind: 'method' });
const isMember = (node: t.Node | null | undefined): node is t.MemberExpression | t.OptionalMemberExpression =>
  t.isMemberExpression(node) || t.isOptionalMemberExpression(node);
const isCall = (node: t.Node): node is t.CallExpression | t.OptionalCallExpression => t.isCallExpression(node) || t.isOptionalCallExpression(node);
const childrenOf = (node: t.Node): t.Node[] => (t.VISITOR_KEYS[node.type] ?? [])
  .flatMap(key => (node as unknown as Record<string, t.Node | (t.Node | null)[] | null | undefined>)[key] ?? [])
  .filter((child): child is t.Node => child !== null);
const keyOf = (node: t.ObjectProperty | t.ObjectMethod) => t.isObjectProperty(node) ? propertyName(node)
  : node.computed ? undefined : t.isIdentifier(node.key) ? node.key.name : t.isStringLiteral(node.key) ? node.key.value : undefined;

/** The fields a pattern goes through to reach a name: `{ agent: { run } }` reaches `run` by agent, run. */
function pathTo(pattern: t.Node, name: string): string[] | null {
  if (t.isIdentifier(pattern)) return pattern.name === name ? [] : null;
  if (t.isAssignmentPattern(pattern)) return pathTo(pattern.left, name);
  if (!t.isObjectPattern(pattern)) return null;
  for (const item of pattern.properties) {
    const rest = t.isObjectProperty(item) ? pathTo(item.value, name) : null, key = t.isObjectProperty(item) && propertyName(item);
    if (rest && key) return [key, ...rest];
  }
  return null;
}

/**
 * The words a bundle gives to AI. Words that are settled by what is written are shown, through names, fields, functions
 * and files. What only the run settles stays as `${its code}`, and the texts it can be put together from follow below,
 * without the code around them. A `${…}` with no text below is told by the code comparison alone.
 */
export function readAiInstructions(files: readonly BundleSource[]): AiInstruction[] {
  const modules = new Map(files.flatMap(file => {
    const module = file.path.endsWith('.json') ? null : parseScript(file, () => {});
    // Erasing the types keeps every position, so the source can still be quoted as it was written.
    return module ? [[file.path, { ...module, script: module.runtimeScript }] as const] : [];
  }));
  const names = new Map([...modules].map(([path, module]) => [path, moduleNames(module)]));
  const places = new Map<t.Node, { module: Module; scope: Scope; parent: t.Node | null }>();
  for (const module of modules.values()) traverse(module.script as unknown as t.File,
    { enter(path) { if (path.node) places.set(path.node, { module, scope: path.scope, parent: path.parent }); } });
  let depth = 0, steps = 0;
  /** Follows the code one step further, or gives `stop` where the bundle has been followed far enough. */
  function further<T>(stop: T, follow: () => T): T {
    if (depth >= MAX_DEPTH || steps >= MAX_STEPS) return stop;
    depth++; steps++;
    try { return follow(); } finally { depth--; }
  }
  const parentOf = (node: t.Node) => places.get(node)?.parent ?? null;
  const sourceOf = (node: t.Node) => places.get(node)?.module.source.slice(node.start ?? 0, node.end ?? 0) ?? '';
  const bindingOf = (node: t.Identifier) => places.get(node)?.scope.getBinding(node.name);

  /** What another file keeps under an exported name. */
  function exported(from: Module, name: string, source?: string): Binding | undefined {
    const anchor = from.script.program.body[0], own = names.get(from.path)!.exports.find(item => item.name === name);
    const found = source === undefined ? own && findBinding(modules, names, from, own)
      : anchor && findBinding(modules, names, from, { name, local: name, source, anchor });
    return found ? places.get(found.module.script.program as unknown as t.Node)?.scope.getBinding(found.local) : undefined;
  }

  /** The binding that holds a name's value, through imports. */
  function home(binding: Binding): Binding {
    const { node, parent } = binding.path, module = node && places.get(node)?.module;
    if (!module || !t.isImportDeclaration(parent) || !t.isImportSpecifier(node) && !t.isImportDefaultSpecifier(node)) return binding;
    const name = t.isImportDefaultSpecifier(node) ? 'default' : t.isIdentifier(node.imported) ? node.imported.name : node.imported.value;
    return exported(module, name, parent.source.value) ?? binding;
  }

  const changes = new Map<Binding, t.Node[]>();
  /** Where a name is given another value, or the object it holds is changed, also through another name for it. */
  function changesTo(binding: Binding): t.Node[] {
    const known = changes.get(binding);
    if (known) return known;
    changes.set(binding, []);
    const changed = binding.referencePaths.flatMap(({ node }): t.Node[] => {
      let at = node, up = node && parentOf(node), method: string | undefined;
      while (at && isMember(up) && up.object === at) { method = fieldName({ node: up, env: nothing }); at = up; up = parentOf(up); }
      if (!at || !up) return [];
      if (at === node) {
        const called = isCall(up) && up.callee !== at ? settle({ node: up.callee, env: nothing }).node : null;
        const other = t.isVariableDeclarator(up) && up.init === at ? up.id
          : called && isFn(called) && isCall(up) ? called.params[up.arguments.findIndex(arg => arg === at)] : null;
        const alias = t.isIdentifier(other) ? bindingOf(other) : undefined;
        if (alias) return changesTo(alias);
      }
      const assigned = at !== node && (t.isAssignmentExpression(up) && up.left === at || t.isUpdateExpression(up) || t.isUnaryExpression(up, { operator: 'delete' }));
      const called = isCall(up) && (up.callee === at ? method !== undefined && CHANGES_ITS_OBJECT.has(method)
        : up.arguments[0] === at && isMember(up.callee) && t.isIdentifier(up.callee.object, { name: 'Object' }) && fieldName({ node: up.callee, env: nothing }) === 'assign');
      return assigned || called ? [at] : [];
    });
    const all = [...binding.constantViolations.flatMap(({ node }) => node ?? []), ...changed];
    changes.set(binding, all);
    return all;
  }

  /** What a name stands for, or null where the run settles it. */
  function origin(name: Binding, env: Env): Value | null {
    const bound = env.get(name);
    if (bound) return bound;
    const binding = home(name), { node } = binding.path;
    if (!node) return null;
    if (isFn(node)) return { node, env };
    if (!t.isVariableDeclarator(node)) return null;
    const declaration = parentOf(node), loop = declaration && parentOf(declaration);
    if (t.isForOfStatement(loop) && loop.left === declaration) return { node: loop.right, env, part: true };
    // A name of another file is not in this call's hands.
    return node.init ? bind(node.id, { node: node.init, env: binding === name ? env : nothing }).get(binding) ?? null : null;
  }

  /** What each name in a parameter or a declaration receives. */
  function bind(pattern: t.Node, value: Value | null, into = new Map<Binding, Value>()): Map<Binding, Value> {
    if (t.isIdentifier(pattern)) {
      const binding = bindingOf(pattern);
      if (binding && value) into.set(binding, value);
    } else if (t.isAssignmentPattern(pattern)) bind(pattern.left, value ?? { node: pattern.right, env: nothing }, into);
    else if (t.isObjectPattern(pattern) && value && !value.part && pattern.properties.every(item => t.isObjectProperty(item))) {
      for (const item of pattern.properties) {
        if (!t.isObjectProperty(item)) continue;
        const name = propertyName(item), found = name === undefined ? 'unsettled' : field(value, name);
        bind(item.value, found === 'absent' ? null : found === 'unsettled' ? { ...value, part: true } : found, into);
      }
    } else if (value) for (const name of Object.values(t.getBindingIdentifiers(pattern))) bind(name, { ...value, part: true }, into);
    return into;
  }

  function fieldName({ node, env }: Value): string | undefined {
    if (!isMember(node)) return undefined;
    if (!node.computed) return t.isIdentifier(node.property) ? node.property.name : undefined;
    return literalString(settle({ node: node.property, env }).node) ?? undefined;
  }

  /** The last value written for a field, `absent` where none is, or `unsettled` where the code does not settle it. */
  const field = (owner: Value, name: string): Value | 'absent' | 'unsettled' => further<Value | 'absent' | 'unsettled'>('unsettled', () => {
    const { node, env } = settle(owner);
    if (t.isLogicalExpression(node, { operator: '&&' })) return field({ node: node.right, env }, name) === 'absent' ? 'absent' : 'unsettled';
    if (t.isConditionalExpression(node))
      return [node.consequent, node.alternate].every(side => field({ node: side, env }, name) === 'absent') ? 'absent' : 'unsettled';
    if (!t.isObjectExpression(node)) return 'unsettled';
    for (const item of [...node.properties].reverse()) {
      if (t.isSpreadElement(item)) {
        const spread = field({ node: item.argument, env }, name);
        if (spread !== 'absent') return spread;
      } else if (item.computed) return 'unsettled';
      else if (keyOf(item) === name) return t.isObjectProperty(item) ? { node: item.value, env } : isFn(item) ? { node: item, env } : 'unsettled';
    }
    return 'absent';
  });

  /** What a call gives back where the function has one way out. */
  function returned(node: t.CallExpression | t.OptionalCallExpression, env: Env): Value | null {
    const called = settle({ node: node.callee, env });
    if (!isFn(called.node)) return null;
    const { body } = called.node, inside = entering(called, node.arguments, env);
    if (!t.isBlockStatement(body)) return { node: body, env: inside };
    const ways: t.ReturnStatement[] = [];
    const look = (at: t.Node) => { if (t.isReturnStatement(at)) ways.push(at); else if (!t.isFunction(at)) childrenOf(at).forEach(look); };
    look(body);
    const last = body.body.at(-1);
    return ways.length === 1 && ways[0] === last && ways[0]!.argument ? { node: ways[0]!.argument, env: inside } : null;
  }

  function entering(fn: Value, args: readonly t.Node[], env: Env): Env {
    const inside = new Map(fn.env), spread = args.findIndex(arg => t.isSpreadElement(arg));
    (fn.node as Fn).params.forEach((param, index) => {
      const arg = spread >= 0 && index >= spread ? args[spread] : args[index];
      bind(param, arg ? t.isSpreadElement(arg) ? { node: arg.argument, env, part: true } : { node: arg, env } : null, inside);
    });
    return inside;
  }

  const settling = new Set<t.Node>();
  /** Follows a value to where it is written, and stops at the last thing the code settles. */
  const settle = (value: Value): Value => further(value, () => {
    const { node, env } = value;
    if (value.part || settling.has(node)) return value;
    settling.add(node);
    try {
      let next: Value | null = null;
      if (t.isAwaitExpression(node)) next = { node: node.argument, env };
      else if (t.isIdentifier(node)) {
        const name = bindingOf(node);
        if (name && !changesTo(name).length && !changesTo(home(name)).length) next = origin(name, env);
      } else if (isMember(node)) {
        const name = fieldName(value), space = t.isIdentifier(node.object) && bindingOf(node.object)?.path;
        if (name !== undefined && space && t.isImportNamespaceSpecifier(space.node) && t.isImportDeclaration(space.parent)) {
          const binding = exported(places.get(space.node)!.module, name, space.parent.source.value);
          if (binding && !changesTo(binding).length) next = origin(binding, nothing);
        } else if (name !== undefined) {
          const found = field({ node: node.object, env }, name);
          if (typeof found !== 'string') next = found;
        }
      } else if (isCall(node)) next = returned(node, env);
      return next && !next.part ? settle(next) : value;
    } finally { settling.delete(node); }
  });

  /** The texts found so far for one instruction, and the names already followed for them. */
  type Texts = { from: Set<Binding>; found: Set<string> };
  /** Collects the texts a value can be put together from. `printed`: the code itself is shown, so only what it names adds a text. */
  function gather(node: t.Node, env: Env, texts: Texts, printed: boolean): void {
    // What a run waits for is data, whatever the request for it says; what is compared or thrown reaches no one here.
    if (t.isAwaitExpression(node) && !(isCall(node.argument) && isFn(settle({ node: node.argument.callee, env }).node))) return;
    if (t.isThrowStatement(node)) return;
    const parent = parentOf(node);
    if (t.isStringLiteral(node) || t.isTemplateLiteral(node)) {
      const aside = t.isBinaryExpression(parent) && COMPARES.has(parent.operator) || t.isSwitchCase(parent) && parent.test === node ||
        t.isObjectProperty(parent) && parent.key === node || isMember(parent) && parent.property === node;
      const text = t.isStringLiteral(node) ? node.value : node.quasis.map(({ value: { cooked, raw } }, index) =>
        (cooked ?? raw) + (node.expressions[index] ? `\${${sourceOf(node.expressions[index])}}` : '')).join('');
      const said = t.isStringLiteral(node) ? text : node.quasis.map(({ value }) => value.raw).join('');
      if (!printed && !aside && /\p{L}/u.test(said)) texts.found.add(text.trim());
    }
    if (t.isIdentifier(node) && parent && t.isReferenced(node, parent)) {
      const name = bindingOf(node);
      if (!name || texts.from.has(name)) return;
      texts.from.add(name);
      const binding = home(name), at = binding.path.node, value = origin(name, env), within = binding === name ? env : nothing;
      if (value) gather(isFn(value.node) ? value.node.body : value.node, value.env, texts, false);
      else if (t.isVariableDeclarator(at) && at.init) gather(at.init, within, texts, false);
      if (t.isAssignmentPattern(at)) gather(at.right, nothing, texts, false);
      for (const change of new Set([...changesTo(name), ...changesTo(binding)])) {
        let whole: t.Node | null = change;
        while (whole && !t.isStatement(whole)) whole = parentOf(whole);
        if (whole) gather(whole, within, texts, false);
      }
      return;
    }
    for (const child of childrenOf(node)) gather(child, env, texts, printed);
  }

  const literal = ({ node }: Value) => t.isNumericLiteral(node) || t.isBooleanLiteral(node) ? String(node.value) : t.isNullLiteral(node) ? 'null' : null;
  const writing = new Set<t.Node>();
  /** The words of a value, or null where it is not text. */
  const words = (value: Value, texts: Texts): string | null => further(null, () => {
    const { node, env } = settle(value);
    if (writing.has(node)) return null;
    writing.add(node);
    try {
      if (t.isStringLiteral(node)) return node.value;
      if (t.isTemplateLiteral(node)) return node.quasis.map(({ value: { cooked, raw } }, index) => {
        const part = node.expressions[index];
        return (cooked ?? raw) + (part ? put({ node: part, env }, texts) : '');
      }).join('');
      if (t.isBinaryExpression(node, { operator: '+' })) {
        const sides = [node.left, node.right].map(side => ({ side: { node: side, env }, text: words({ node: side, env }, texts) }));
        return sides.every(({ text }) => text === null) ? null : sides.map(({ side, text }) => put(side, texts, text)).join('');
      }
      if (isCall(node) && isMember(node.callee) && fieldName({ node: node.callee, env }) === 'join') {
        const list = settle({ node: node.callee.object, env }), between = node.arguments[0] ? literalString(settle({ node: node.arguments[0], env }).node) : ',';
        if (t.isArrayExpression(list.node) && between !== null && list.node.elements.every(item => item && !t.isSpreadElement(item)))
          return list.node.elements.map(item => put({ node: item!, env: list.env }, texts)).join(between);
      }
      return null;
    } finally { writing.delete(node); }
  });
  /** A value as it stands in an instruction. */
  function put(value: Value, texts: Texts, text = words(value, texts)): string {
    const known = text ?? literal(settle(value));
    if (known !== null) return known;
    gather(value.node, value.env, texts, true);
    return `\${${sourceOf(value.node)}}`;
  }

  const told: AiInstruction[] = [];
  function tell(input: Value): void {
    const given = field(input, 'instruction'), instruction = given === 'absent' ? field(input, 'prompt') : given;
    if (instruction === 'absent') return;
    const purpose = field(input, 'purpose'), texts: Texts = { from: new Set(), found: new Set() };
    const text = put(instruction === 'unsettled' ? input : instruction, texts);
    const each = { purpose: typeof purpose === 'string' ? null : words(purpose, { from: new Set(), found: new Set() }),
      text: [text, ...texts.found.size ? [[...texts.found].map(found => `- ${found}`).join('\n')] : []].join('\n\n') };
    if (!told.some(other => other.purpose === each.purpose && other.text === each.text)) told.push(each);
  }

  /** The context's fields a callee goes through, whatever name holds them. */
  const way = ({ node, env }: Value): string[] => further(['?'], () => {
    if (isMember(node)) return [...way({ node: node.object, env }), fieldName({ node, env }) ?? '?'];
    if (!t.isIdentifier(node)) return ['?'];
    const name = bindingOf(node), bound = name && env.get(name), at = name?.path.node;
    if (bound && !bound.part) return way(bound);
    const pattern = t.isVariableDeclarator(at) ? at.id : at, path = pattern ? pathTo(pattern, node.name) : null;
    if (t.isVariableDeclarator(at) && at.init && path) return [...way({ node: at.init, env }), ...path];
    return path?.length ? path : [node.name];
  });
  const callsAi = (callee: Value) => aiOperations.has(way(callee).slice(-2).join('.'));

  const entered = new Set<t.Node>(), quiet = new Set<t.Node>();
  const traced = new Set<t.Node>();
  let found = 0, circles = 0;
  /** Reads the calls a function makes, with what each call of it hands over. */
  function enter(fn: Value, env: Env): void {
    if (quiet.has(fn.node)) return;
    if (entered.has(fn.node)) { circles++; return; }
    entered.add(fn.node);
    const before = found + circles;
    childrenOf(fn.node).forEach(child => visit(child, env));
    if (found + circles === before) quiet.add(fn.node);
    entered.delete(fn.node);
  }
  function visit(node: t.Node, env: Env): void {
    const parent = parentOf(node);
    // A function with a name is read where it is used.
    if (t.isFunctionDeclaration(node) || isFn(node) && t.isVariableDeclarator(parent)) return;
    if (isFn(node) && parent && isCall(parent) && isMember(parent.callee)) {
      const inside = new Map(env);
      for (const param of node.params) for (const name of Object.values(t.getBindingIdentifiers(param)))
        bind(name, { node: parent.callee.object, env, part: true }, inside);
      env = inside;
    } else if (t.isIdentifier(node) && parent && t.isReferenced(node, parent) && !(isCall(parent) && parent.callee === node)) {
      const used = settle({ node, env });
      if (isFn(used.node)) enter(used, used.env);
    } else if (isCall(node)) {
      const input = node.arguments[0];
      if (callsAi({ node: node.callee, env })) {
        found++;
        traced.add(node);
        if (input) tell(t.isSpreadElement(input) ? { node: input.argument, env, part: true } : { node: input, env });
      } else {
        const called = settle({ node: node.callee, env });
        if (isFn(called.node)) enter(called, entering(called, node.arguments, env));
      }
    }
    for (const child of childrenOf(node)) visit(child, env);
  }

  const main = modules.get(AUTOMATION_BUNDLE_LIMITS.entry);
  for (const phase of ['condition', 'run']) {
    const binding = main && exported(main, phase), fn = binding && origin(binding, nothing);
    if (fn && isFn(fn.node)) enter(fn, nothing);
  }
  // A call no path from the program reached, such as one in a class, is read as it stands.
  for (const node of [...places.keys()]) if (isCall(node) && !traced.has(node) && callsAi({ node: node.callee, env: nothing })) visit(node, nothing);
  return told;
}
