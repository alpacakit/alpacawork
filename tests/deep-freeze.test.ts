import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deepFreeze } from '@alpacawork/core';
import { AGENT_ADAPTERS } from '@alpacawork/contract/agent-adapters';

test('deepFreeze freezes new trees deeply, terminates on cycles, and stops immediately on frozen objects', () => {
  // 1. A newly built tree is deeply frozen without changing serialization or own keys.
  const plain = { nested: [{ value: 3 }] };
  const before = JSON.stringify(plain);
  assert.equal(deepFreeze(plain), plain);
  assert.equal(JSON.stringify(plain), before);
  assert.deepEqual(Reflect.ownKeys(plain), ['nested'], 'freezing adds no schema-visible keys');
  assert.deepEqual(plain, { nested: [{ value: 3 }] });
  assert.throws(() => { plain.nested[0]!.value = 4; }, TypeError);

  const inherited = Object.assign(Object.create(deepFreeze({ parent: true })), { own: { value: 1 } });
  deepFreeze(inherited);
  assert.throws(() => { inherited.own.value = 2; }, TypeError);

  // 2. Cyclic object graphs terminate cleanly and are frozen.
  const cyclic: { child?: unknown; value: number } = { value: 1 };
  cyclic.child = cyclic;
  assert.equal(deepFreeze(cyclic), cyclic);
  assert.throws(() => { cyclic.value = 2; }, TypeError);

  // 3. An already-frozen object returns without recursing into its children, while deeply frozen children stay immutable.
  let getterReads = 0;
  const alreadyFrozen = Object.freeze({
    get nested() {
      getterReads++;
      return { value: 1 };
    },
  });
  assert.equal(deepFreeze(alreadyFrozen), alreadyFrozen);
  assert.equal(getterReads, 0, 'deepFreeze must not traverse children of an already-frozen object');

  const deepChild = { leaf: { count: 1 } };
  const frozenRoot = deepFreeze({ child: deepChild });
  assert.equal(deepFreeze(frozenRoot), frozenRoot);
  assert.throws(() => { deepChild.leaf.count = 2; }, TypeError);

  // Built-in adapter descriptors keep the same invariant (no unfrozen nested objects).
  assert.equal(Object.isFrozen(AGENT_ADAPTERS.claude.contextDefaults), true);
  assert.equal(Object.isFrozen(AGENT_ADAPTERS.claude.contextDefaults.opus), true);
});
