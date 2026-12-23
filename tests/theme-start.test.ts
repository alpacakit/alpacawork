import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Script } from 'node:vm';

const read = (path: string) => readFileSync(new URL(`../apps/web/${path}`, import.meta.url), 'utf8');

test('a page served in the system theme is in the OS theme before it is first painted', () => {
  const script = new Script(read('public/theme-start.js'));
  const open = (served: string, dark: boolean) => {
    const attributes: Record<string, string> = { 'data-theme': served };
    script.runInNewContext({ window: { matchMedia: () => ({ matches: dark }) }, document: { documentElement: {
      getAttribute: (name: string) => attributes[name], setAttribute: (name: string, value: string) => { attributes[name] = value; } } } });
    return attributes['data-theme'];
  };
  assert.deepEqual([open('system', true), open('system', false), open('light', true)], ['dark', 'light', 'light']);
  // Only a script that blocks the head runs before the first paint.
  assert.match(read('index.html'), /<script src="\/theme-start\.js"><\/script>\s*<\/head>/);
});
