import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inlineNodes, type InlineNode } from '@alpacawork/contract/markdown';
import { inlineLinks } from '@alpacawork/contract/report-media';

const shape = (nodes: InlineNode[]): unknown[] => nodes.map(node => {
  if (node.kind === 'text') return ['text', node.text];
  if (node.kind === 'code') return ['code', node.text];
  if (node.kind === 'strong') return ['strong', shape(node.children)];
  if (node.kind === 'link') return ['link', node.image, node.href, shape(node.children)];
  return ['element', node.tag, shape(node.children)];
});

test('CommonMark multi-backtick code spans keep inner backticks and markup literal', () => {
  assert.deepEqual(shape(inlineNodes('``a `b` c``', { markdown: true })), [['code', 'a `b` c']]);
  assert.deepEqual(shape(inlineNodes('``<img src=x> [evil](https://evil.invalid) **bold** https://evil.invalid T12 &amp;``', { markdown: true })),
    [['code', '<img src=x> [evil](https://evil.invalid) **bold** https://evil.invalid T12 &amp;']]);
  assert.deepEqual(shape(inlineNodes('```a `` b```', { markdown: true })), [['code', 'a `` b']]);
  assert.deepEqual(shape(inlineNodes('`` `x` `` **bold** [ok](https://ok.test)', { markdown: true })), [
    ['code', '`x`'],
    ['text', ' '],
    ['strong', [['text', 'bold']]],
    ['text', ' '],
    ['link', false, 'https://ok.test', [['text', 'ok']]],
  ]);
});

test('code span spaces are stripped only when both ends have one and the content is not all spaces', () => {
  assert.deepEqual(shape(inlineNodes('``  spaced  ``', { markdown: true })), [['code', ' spaced ']]);
  assert.deepEqual(shape(inlineNodes('``   ``', { markdown: true })), [['code', '   ']]);
  assert.deepEqual(shape(inlineNodes('` a `', { markdown: true })), [['code', 'a']]);
  assert.deepEqual(shape(inlineNodes('`  a`', { markdown: true })), [['code', '  a']]);
});

test('Markdown links inside multi-backtick code spans are not link spans', () => {
  const links = inlineLinks('``[evil](https://evil.invalid)`` and [ok](https://ok.test)');
  assert.deepEqual(links.map(link => link.href), ['https://ok.test']);
});
