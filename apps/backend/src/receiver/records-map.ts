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
function* entries<V>(root: Node<V> | undefined): Generator<[string, V]> {
  if (!root) return;
  yield* entries(root.left); yield [root.key, root.value]; yield* entries(root.right);
}
function someNode<V>(root: Node<V> | undefined, test: (key: string, value: V) => boolean): boolean {
  return root !== undefined && (someNode(root.left, test) || test(root.key, root.value) || someNode(root.right, test));
}
function compareFrom(text: string, offset: number, key: string): number {
  const n = text.length - offset;
  const limit = n < key.length ? n : key.length;
  for (let i = 0; i < limit; i++) {
    const diff = text.charCodeAt(offset + i) - key.charCodeAt(i);
    if (diff !== 0) return diff;
  }
  return n - key.length;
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
  /** Look up `text.slice(offset)` without allocating a substring. */
  getFrom(text: string, offset: number): V | undefined {
    let current = this.root;
    while (current) {
      const diff = compareFrom(text, offset, current.key);
      if (diff === 0) return current.value;
      current = diff < 0 ? current.left : current.right;
    }
    return undefined;
  }
  firstKey(): string | undefined {
    let current = this.root;
    if (!current) return undefined;
    while (current.left) current = current.left;
    return current.key;
  }
  some(test: (key: string, value: V) => boolean): boolean { return someNode(this.root, test); }
  has(key: string) { return this.get(key) !== undefined; }
  /** Setting the value a key already holds returns this map, so an unchanged read shares the whole tree. */
  set(key: string, value: V): RecordsMap<V> {
    const root = put(this.root, key, value);
    return root === this.root ? this : new RecordsMap(root);
  }
  delete(key: string): RecordsMap<V> { return this.has(key) ? new RecordsMap(remove(this.root, key)) : this; }
  [Symbol.iterator]() { return entries(this.root); }
  *keys() { for (const [key] of this) yield key; }
  *values() { for (const [, value] of this) yield value; }
}
/**
 * A relation keeps contributors distinct, so removing one reference cannot remove another's identical edge. Each edge's
 * contributors are a small frozen list (almost always one), and a change that leaves them as they were returns this
 * index itself, so an unchanged relation stays the same object across publications.
 */
export class RecordsIndex {
  constructor(private readonly rows = new RecordsMap<RecordsMap<readonly string[]>>()) {}
  values(key: string): readonly string[] { return [...(this.rows.get(key)?.keys() ?? [])]; }
  first(key: string): string | undefined { return this.rows.get(key)?.firstKey(); }
  count(key: string): number { return this.rows.get(key)?.size ?? 0; }
  hasKey(key: string): boolean { return (this.rows.get(key)?.size ?? 0) > 0; }
  someValue(key: string, test: (value: string) => boolean): boolean {
    const group = this.rows.get(key);
    return group !== undefined && group.some(value => test(value));
  }
  sources(key: string, value: string): readonly string[] | undefined { return this.rows.get(key)?.get(value); }
  hasSource(key: string, value: string, source: string): boolean {
    const sources = this.rows.get(key)?.get(value);
    return sources !== undefined && sources.includes(source);
  }
  change(key: string, value: string, source: string, add: boolean): RecordsIndex {
    const group = this.rows.get(key) ?? new RecordsMap<readonly string[]>();
    const sources = group.get(value) ?? [];
    if (sources.includes(source) === add) return this;
    const next = add ? Object.freeze([...sources, source]) : Object.freeze(sources.filter(item => item !== source));
    const changed = next.length ? group.set(value, next) : group.delete(value);
    return new RecordsIndex(changed.size ? this.rows.set(key, changed) : this.rows.delete(key));
  }
}
