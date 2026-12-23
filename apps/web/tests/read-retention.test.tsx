import { expect, test } from 'vitest';
import { readDataSize, readSize } from '../src/data/read-retention';

test('payload and envelope sizes equal actual JSON UTF8, including omission and escaped text', () => {
  const record = (data: unknown) => ({ key: ['task', '/😀', 'T1'], query: { state: { data, status: 'success' } } });
  for (const data of [undefined, null, false, 0, '', '日本語 😀\n"\\', [], { body: '日本語 😀\n"\\', rows: [1, null] }]) {
    expect(readDataSize(data, record)).toBe(readSize(record(data)));
  }
  const data = { body: 'before' };
  expect(readDataSize(data, record)).toBe(readSize(record(data)));
  data.body = 'after 😀';
  expect(readDataSize(data, record)).toBe(readSize(record(data)));
});
