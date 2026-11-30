import { expect, test } from 'vitest';
import { findSnippets, typedKey } from '@/domain/snippets';

const list = [
  { key: 'prerelease', text: 'then ship it', category: 'GitHub' },
  { key: 'Review', text: 'check it', category: 'QA' },
  { key: 'ux', text: 'look at it', category: null },
];
test('a typed key comes before a key that holds it, then a category or text that does', () => {
  expect(findSnippets(list, 're').map(each => each.key)).toEqual(['Review', 'prerelease']);
  expect(findSnippets(list, 'ＲＥＶ').map(each => each.key)).toEqual(['Review']);
  expect(findSnippets(list, 'qa').map(each => each.key)).toEqual(['Review']);
  expect(findSnippets(list, ';ux').map(each => each.key)).toEqual(['ux']);
});
test('narrowed to a category, only its snippets match', () => {
  expect(findSnippets(list, 're', 'GitHub').map(each => each.key)).toEqual(['prerelease']);
  expect(findSnippets(list, '', 'QA').map(each => each.key)).toEqual(['Review']);
});
test('only the start of a key is that key typed', () => {
  expect(typedKey('Review', 'ｒｅ')).toBe(true);
  expect(typedKey('merge', 're')).toBe(false);
});
