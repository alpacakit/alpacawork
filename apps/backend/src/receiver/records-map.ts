/** Path-copying AVL map: a publication shares every branch that its changes did not touch. */
type Node<V> = { readonly key: string; readonly value: V; readonly left?: Node<V>; readonly right?: Node<V>; readonly height: number; readonly size: number };
const height = <V>(node: Node<V> | undefined) => node?.height ?? 0;
const size = <V>(node: Node<V> | undefined) => node?.size ?? 0;
const node = <V>(key: string, value: V, left?: Node<V>, right?: Node<V>): Node<V> =>
  ({ key, value, left, right, height: 1 + Math.max(height(left), height(right)), size: 1 + size(left) + size(right) });
function balance<V>(root: Node<V>): Node<V> {
  if (height(root.left) - height(root.right) > 1) {
    let left = root.left!;
    if (height(left.right) > height(left.left)) {
      const middle = left.right!;
      left = node(middle.key, middle.value, node(left.key, left.value, left.left, middle.left), middle.right);
    }
    return node(left.key, left.value, left.left, node(root.key, root.value, left.right, root.right));
  }
  if (height(root.right) - height(root.left) > 1) {
    let right = root.right!;
    if (height(right.left) > height(right.right)) {
      const middle = right.left!;
      right = node(middle.key, middle.value, middle.left, node(right.key, right.value, middle.right, right.right));
    }
    return node(right.key, right.value, node(root.key, root.value, root.left, right.left), right.right);
  }
  return root;
}
function put<V>(root: Node<V> | undefined, key: string, value: V): Node<V> {
  if (!root) return node(key, value);
  if (key === root.key) return value === root.value ? root : node(key, value, root.left, root.right);
  if (key < root.key) {
    const left = put(root.left, key, value);
    return left === root.left ? root : balance(node(root.key, root.value, left, root.right));
  }
  const right = put(root.right, key, value);
  return right === root.right ? root : balance(node(root.key, root.value, root.left, right));
}
function remove<V>(root: Node<V> | undefined, key: string): Node<V> | undefined {
  if (!root) return undefined;
  if (key < root.key) return balance(node(root.key, root.value, remove(root.left, key), root.right));
  if (key > root.key) return balance(node(root.key, root.value, root.left, remove(root.right, key)));
  if (!root.left) return root.right;
  if (!root.right) return root.left;
  let next = root.right;
  while (next.left) next = next.left;
  return balance(node(next.key, next.value, root.left, remove(root.right, next.key)));
}
function* entries<V>(root: Node<V> | undefined, start = ''): Generator<[string, V]> {
  if (!root) return;
  if (start <= root.key) { yield* entries(root.left, start); yield [root.key, root.value]; }
  yield* entries(root.right, start);
}
export class RecordsMap<V> implements Iterable<[string, V]> {
  constructor(private readonly root?: Node<V>) {}
  get size() { return size(this.root); }
  get(key: string): V | undefined {
    let current = this.root;
    while (current) {
      if (key === current.key) return current.value;
      current = key < current.key ? current.left : current.right;
    }
    return undefined;
  }
  has(key: string) { return this.get(key) !== undefined; }
  /** Setting the value a key already holds returns this map, so an unchanged read shares the whole tree. */
  set(key: string, value: V): RecordsMap<V> {
    const root = put(this.root, key, value);
    return root === this.root ? this : new RecordsMap(root);
  }
  delete(key: string): RecordsMap<V> { return this.has(key) ? new RecordsMap(remove(this.root, key)) : this; }
  [Symbol.iterator]() { return entries(this.root); }
  /** The entries whose key is `start` or after it, in key order. */
  from(start: string) { return entries(this.root, start); }
  *keys() { for (const [key] of this) yield key; }
  *values() { for (const [, value] of this) yield value; }
}
/**
 * A relation's edges, each under one key made of its source key and its value, so an edge costs one map entry and a key's
 * values are the consecutive entries after the key. An edge keeps its contributors distinct, so removing one reference
 * cannot remove another's identical edge; they are a small frozen list (almost always one). A change that leaves them as
 * they were returns this index itself, so an unchanged relation stays the same object across publications.
 */
export class RecordsIndex {
  constructor(private readonly edges = new RecordsMap<readonly string[]>()) {}
  values(key: string): readonly string[] {
    const prefix = edgePrefix(key), values: string[] = [];
    for (const [edge] of this.edges.from(prefix)) {
      if (!edge.startsWith(prefix)) break;
      values.push(edge.slice(prefix.length));
    }
    return values;
  }
  change(key: string, value: string, source: string, add: boolean): RecordsIndex {
    const edge = edgePrefix(key) + value, sources = this.edges.get(edge) ?? [];
    if (sources.includes(source) === add) return this;
    const next = add ? Object.freeze([...sources, source]) : Object.freeze(sources.filter(item => item !== source));
    return new RecordsIndex(next.length ? this.edges.set(edge, next) : this.edges.delete(edge));
  }
}
/** The key with its length first: one key's edges are consecutive, and no other key's edge starts the same way. */
const edgePrefix = (key: string) => `${key.length}:${key}`;
