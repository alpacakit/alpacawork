/** Persistent binary trie with additive summaries. Replacing a contribution recomputes the path's totals from its
 * children, so repairing a bad cached total does not subtract from that bad value or scan a scope's members. */
interface Entry {
  readonly own?: readonly number[];
  readonly zero?: Entry;
  readonly one?: Entry;
  readonly total: readonly number[];
}
export class AggregateTotals {
  constructor(private readonly root?: Entry) {}
  get total(): readonly number[] { return this.root?.total ?? []; }
  set(key: string, value: readonly number[] | undefined): AggregateTotals {
    const put = (entry: Entry | undefined, bit: number): Entry | undefined => {
      let { own, zero, one } = entry ?? {};
      if (bit === key.length * 16) own = value;
      else if ((key.charCodeAt(bit >>> 4) >>> (15 - (bit & 15))) & 1) one = put(one, bit + 1);
      else zero = put(zero, bit + 1);
      if (!own && !zero && !one) return undefined;
      const size = Math.max(own?.length ?? 0, zero?.total.length ?? 0, one?.total.length ?? 0);
      const total = Array.from({ length: size }, (_, index) => (own?.[index] ?? 0) + (zero?.total[index] ?? 0) + (one?.total[index] ?? 0));
      return { own, zero, one, total };
    };
    return new AggregateTotals(put(this.root, 0));
  }
  /** Read-only path check matching `set(key, expected)` without allocating trie nodes or arrays. */
  verifyPath(key: string, expected: readonly number[] | undefined): boolean {
    const bits = key.length * 16;
    let entry = this.root;
    for (let bit = 0; bit <= bits; bit++) {
      if (!entry) return expected === undefined;
      const own = entry.own, zero = entry.zero, one = entry.one, total = entry.total;
      const size = Math.max(own?.length ?? 0, zero?.total.length ?? 0, one?.total.length ?? 0);
      if (total.length !== size) return false;
      for (let i = 0; i < size; i++) {
        if (total[i] !== (own?.[i] ?? 0) + (zero?.total[i] ?? 0) + (one?.total[i] ?? 0)) return false;
      }
      if (bit === bits) {
        if (expected === undefined) return own === undefined;
        if (!own || own.length !== expected.length) return false;
        for (let i = 0; i < expected.length; i++) if (own[i] !== expected[i]) return false;
        return true;
      }
      entry = ((key.charCodeAt(bit >>> 4) >>> (15 - (bit & 15))) & 1) ? one : zero;
    }
    return false;
  }
}
