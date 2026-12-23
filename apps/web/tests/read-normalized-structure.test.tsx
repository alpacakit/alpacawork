import { afterEach, expect, test, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { personalSettingsResponseSchema } from '@alpacawork/contract';
import { projectedIndexSchema } from '@alpacawork/contract/control';
import { captureReadProof, cutReadScope, evaluateRead, isReadDataImmutable, readIndex, readCheckpointIndex } from '../src/data/read-model';
import { receiveFullIndex } from '../src/data/resources';
import { dto, indexOf, tree, viewsOf } from './fixtures';

const clients: QueryClient[] = [];
afterEach(() => { clients.splice(0).forEach(client => client.clear()); vi.restoreAllMocks(); });
const source = () => tree({ tasks: [dto({ id: 'T1' })] });
const canonical = () => projectedIndexSchema.parse(indexOf(source()));
const entry = (data: ReturnType<typeof canonical>) => ({ key: ['index'], data, proof: captureReadProof(data, ['index']) });
function installCodec(codec: z.ZodType) {
  return vi.spyOn(projectedIndexSchema, 'safeParse').mockImplementation(value => codec.safeParse(value) as ReturnType<typeof projectedIndexSchema.safeParse>);
}

test('the checkpoint takes the parse the structure proof made, so an index read is parsed once', () => {
  const data = canonical(), parse = vi.spyOn(projectedIndexSchema, 'safeParse');
  for (let n = 0; n < 4; n++) expect(evaluateRead(data, entry(data)).state).toBe('current');
  expect(isReadDataImmutable(data)).toBe(true);
  expect(readCheckpointIndex(data)).toBe(data); expect(readCheckpointIndex(data)).toBe(data);
  expect(parse).toHaveBeenCalledTimes(1);
});

test('an index a browser saved before a row fact existed is not restored, so the row is read afresh', () => {
  const saved = canonical() as unknown as { tasks: { rowFacts: Record<string, unknown> }[] };
  delete saved.tasks[0]!.rowFacts.runningRuns;
  expect(readCheckpointIndex(saved)).toBeUndefined();
});

test('the structure proof of one raw value holds for its complete semantic key alone', () => {
  const index = canonical(); index.person.settings = 'settings-revision';
  const data = { values: {}, revision: index.person.settings };
  const firstKey = ['person-settings', index.root], otherKey = ['person-settings', index.root + '/other'];
  const parse = vi.spyOn(personalSettingsResponseSchema, 'safeParse');
  expect(evaluateRead(index, { key: firstKey, data, proof: captureReadProof(index, firstKey) }).state).toBe('current');
  expect(evaluateRead(index, { key: otherKey, data, proof: captureReadProof(index, otherKey) }).state).toBe('invalid');
  expect(parse).toHaveBeenCalledTimes(2); // Full-key structure is independent of current qualification.
});

test('a failed parse creates no structure proof', () => {
  const data = { ...canonical(), rev: -1 }, parse = vi.spyOn(projectedIndexSchema, 'safeParse');
  expect(evaluateRead(data, entry(data)).state).toBe('invalid');
  expect(readCheckpointIndex(data)).toBeUndefined();
  expect(parse).toHaveBeenCalledTimes(2);
});

test('hostile JSON input is rejected before the codec, and a view is proved for its own key alone', () => {
  const data = canonical(), parse = vi.spyOn(projectedIndexSchema, 'safeParse'), getter = vi.fn(() => data.rev);
  for (const corrupt of [
    (value: any) => Object.defineProperty(value, 'rev', { get: getter, enumerable: true }),
    (value: any) => Object.setPrototypeOf(value, Object.create(null)),
    (value: any) => { value.tasks.length += 1; },
    (value: any) => { value.extra = value; },
    (value: any) => { value.rev = Infinity; },
  ]) {
    const raw = structuredClone(data); corrupt(raw); expect(readCheckpointIndex(raw)).toBeUndefined();
  }
  expect(getter).not.toHaveBeenCalled(); expect(parse).not.toHaveBeenCalled();
  const view = viewsOf(source()).find(item => item.task.id === 'T1')!;
  const read = (id: string) => { const key = ['task', data.root, id]; return evaluateRead(data, { key, data: view, proof: captureReadProof(data, key) }).state; };
  expect(read('T1')).toBe('current');
  expect(read('T2')).toBe('invalid');
});

test('checkpoint contexts stay detached from the live index scope', () => {
  const data = canonical(), client = new QueryClient(); clients.push(client); receiveFullIndex(client, data);
  const live = readIndex(client)!;
  const normalized = readCheckpointIndex(live)!;
  // A context that has moved on: it requires a later version of T1's view than the one read.
  const context = { ...normalized, requiredPv: { ...data.requiredPv, view: { T1: 1 } } } as unknown as typeof data;
  const view = viewsOf(source()).find(item => item.task.id === 'T1')!;
  const key = ['task', live.root, 'T1'], read = { key, data: view, proof: captureReadProof(live, key) };
  cutReadScope(client);
  expect(evaluateRead(live, read)).toMatchObject({ state: 'unverified', persist: true });
  expect(evaluateRead(context, read)).toMatchObject({ state: 'obsolete', persist: false });
});

test('checkpoint normalization shares immutable JSON', () => {
  const data = canonical(), parse = vi.spyOn(projectedIndexSchema, 'safeParse');
  const snapshot = readCheckpointIndex(data)!;
  expect(snapshot).toBe(data); expect(isReadDataImmutable(snapshot)).toBe(true);
  expect(readCheckpointIndex(data)).toBe(snapshot); expect(parse).toHaveBeenCalledTimes(1);
});

test('checkpoint normalization preserves transformed values and does not reuse another codec output', () => {
  const data = canonical(), base = projectedIndexSchema.clone();
  const before = readCheckpointIndex(data)!;
  const parse = installCodec(base.transform(value => ({ ...value, root: 'normalized-other-root' })));
  const transformed = readCheckpointIndex(data)!;
  expect(transformed.root).toBe('normalized-other-root'); expect(data.root).toBe(before.root);
  expect(isReadDataImmutable(transformed)).toBe(true); expect(transformed.tasks).toBe(data.tasks);
  expect(readCheckpointIndex(data)).toBe(transformed); expect(parse).toHaveBeenCalledTimes(1);
  parse.mockRestore();
  expect(readCheckpointIndex(data)?.root).toBe(data.root);
});

test('a pending parse from the previous codec cannot supply a checkpoint snapshot', () => {
  const data = canonical(), base = projectedIndexSchema.clone();
  expect(evaluateRead(data, entry(data)).state).toBe('current');
  const parse = installCodec(base.transform(value => ({ ...value, root: 'normalized-after-pending' })));
  expect(readCheckpointIndex(data)?.root).toBe('normalized-after-pending');
  expect(parse).toHaveBeenCalledTimes(1);
});
