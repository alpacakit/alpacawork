import { expect, test } from 'vitest';
import { callsSnippet, findSnippets, searchSnippets } from '@/domain/snippets';

const list = [
  { id: 'prerelease', key: 'prerelease', text: 'then ship it', category: 'GitHub' },
  { id: 'review', key: 'Review', text: 'check it', category: 'QA' },
  { id: 'ux', key: 'ux', text: 'look at it', category: null },
  { id: 'reply', key: null, text: 'Reply in\nthree lines', category: null },
];
const found = (typed: string, category?: string) => findSnippets(list, typed, category).map(each => each.id);
test('what calls a snippet, its key or else its text, is matched from its start before words it only holds', () => {
  expect(found('re')).toEqual(['review', 'reply', 'prerelease']);
  expect(found('ＲＥＶ')).toEqual(['review']);
  expect(found('reply in three')).toEqual(['reply']);
  expect(found('qa')).toEqual(['review']);
  expect(found('three')).toEqual(['reply']);
});
test('past a space only a start still matches', () => {
  expect(found('three lines')).toEqual([]);
  expect(found(' ')).toEqual([]);
  expect(found('review ')).toEqual([]);
});
test('narrowed to a category, only its snippets match', () => {
  expect(found('re', 'GitHub')).toEqual(['prerelease']);
  expect(found('', 'QA')).toEqual(['review']);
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
