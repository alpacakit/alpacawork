/** The built stylesheet: crossing a width it asks of the window has the browser work out every style on the page again. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

/** A phone's width (`narrow:`, apps/web/src/styles/variants.css): the one place the whole layout changes. */
const PHONE = 700;
const assets = new URL('../apps/backend/public/assets/', import.meta.url);

test('no width above a phone\'s is asked of the window: a part asks the room it stands in', () => {
  const css = readdirSync(assets).filter(name => name.endsWith('.css')).map(name => readFileSync(new URL(name, assets), 'utf8')).join('\n');
  const asked = [...css.matchAll(/@media[^{]*width[^{]*/g)].map(([query]) => query);
  assert.ok(asked.length > 0, 'the phone\'s own width is in the build');
  const wider = asked.filter(query => [...query.matchAll(/([\d.]+)(px|rem|em)/g)]
    .some(([, size, unit]) => Number(size) * (unit === 'px' ? 1 : 16) > PHONE));
  assert.deepEqual([...new Set(wider)], [], 'use a container query (@container) instead');
});
