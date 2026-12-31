import { expect, test } from 'vitest';
import { searchSnippets, snippetSetInput } from '@alpacawork/contract';
import { callsSnippet, findSnippets, inInputOrder, inUseOrder, restoredSnippet } from '@/domain/snippets';

const list = [
  { id: 'prerelease', key: 'prerelease', text: 'then ship it', category: 'GitHub' },
  { id: 'review', key: 'Review', text: 'check it', category: 'QA' },
  { id: 'ux', key: 'ux', text: 'look at it', category: null },
  { id: 'reply', key: null, text: 'Reply in\nthree lines', category: null },
].map(each => ({ ...each, addedAt: '2026-09-01T00:00:00Z' }));
const found = (typed: string, startsOnly?: boolean) => findSnippets(list, typed, startsOnly).map(each => each.id);
test('what calls a snippet, its key or else its text, is matched from its start before words it only holds', () => {
  expect(found('re')).toEqual(['review', 'reply', 'prerelease']);
  expect(found('ＲＥＶ')).toEqual(['review']);
  expect(found('reply in three')).toEqual(['reply']);
  expect(found('qa')).toEqual(['review']);
  expect(found('three')).toEqual(['reply']);
});
test('past a space only a start still matches', () => {
  expect(found('three lines')).toEqual([]);
  expect(found('then sh')).toEqual(['prerelease']);
  expect(found(' ')).toEqual([]);
  expect(found('review ')).toEqual([]);
});
test('asked for starts, words a snippet only holds are not matched', () => {
  expect(found('re', true)).toEqual(['review', 'reply']);
});
test('only the start of what calls a snippet is that snippet typed', () => {
  expect(callsSnippet(list[1]!, 'ｒｅ')).toBe(true);
  expect(callsSnippet(list[1]!, 'check')).toBe(false);
  expect(callsSnippet(list[3]!, 'reply i')).toBe(true);
});
test('a search finds words anywhere', () => {
  expect(searchSnippets(list, ';ux').map(each => each.id)).toEqual(['ux']);
  expect(searchSnippets(list, 'three lines').map(each => each.id)).toEqual(['reply']);
});

test('the lists show what is new first, then what is put into the input most, and otherwise the latest added first', () => {
  const used = [{ ...list[0]!, uses: 1 }, list[1]!, { ...list[2]!, uses: 5 }, { ...list[3]!, unseen: true as const }];
  expect(inUseOrder(used).map(each => each.id)).toEqual(['reply', 'ux', 'prerelease', 'review']);
  // Typed, what calls a snippet still leads; among those, the same order.
  expect(findSnippets(inUseOrder(used), 'r').map(each => each.id)).toEqual(['reply', 'review', 'prerelease']);
  // Put in as often, the latest added leads.
  expect(inUseOrder(list).map(each => each.id)).toEqual(['reply', 'ux', 'review', 'prerelease']);
});
test("the input's list keeps what was added in the last three days on top, seen and used or not, the latest first", () => {
  const now = Date.parse('2026-11-24T09:00:00Z'), ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
  const [old, justOver, justUnder, latest] = list;
  const saved = [{ ...old!, uses: 9 }, { ...justOver!, addedAt: ago(72) }, { ...justUnder!, addedAt: ago(71), uses: 1 }, { ...latest!, addedAt: ago(1) }];
  expect(inInputOrder(saved, now)).toEqual([saved[3], saved[2], saved[0], saved[1]]);
  // One an AI added and no list has shown is new however long ago that was.
  expect(inInputOrder([saved[0]!, { ...saved[1]!, unseen: true }], now).map(each => each.id)).toEqual([justOver!.id, old!.id]);
});
test('a deleted snippet the lists counted and marked can be put back', () => {
  const held = { id: 'ai', key: 'pr', text: 'open a PR', category: null, uses: 2, unseen: true, auto: true, addedAt: '2026-09-01T00:00:00Z' } as const;
  expect(snippetSetInput.safeParse({ ...restoredSnippet(held), expectedRevision: 'r' }).success).toBe(true);
});
