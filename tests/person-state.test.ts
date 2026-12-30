import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPersonSettings, createNoticeState, createSnippets, savedLanguage } from '@alpacawork/backend/test-dist/receiver/person-state.js';
import { FileWriter } from '@alpacawork/backend/test-dist/raw/storage.js';
import { morningUntil, personalSettings, snippetSetInput, type SettingDefinition } from '@alpacawork/contract';

function synthetic(run: (root: string) => Promise<void>) {
  return async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'person-')));
    try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
  };
}
test('personal settings initialize once, save with CAS, and reject invalid or corrupt input', synthetic(async (root) => {
  const settings = createPersonSettings(root);
  await settings.initializeLanguage('ja-JP,ja;q=0.9,en;q=0.8');
  const first = settings.get();
  assert.equal(first.values.language, 'ja');
  assert.equal(savedLanguage(root), 'ja');
  assert.equal(first.values['depth.desktop'], undefined);
  assert.equal(first.values['depth.mobile'], undefined);
  assert.equal(await settings.initializeLanguage('en-US'), null);
  assert.deepEqual(settings.get(), first);
  const changed = await settings.save({ theme: 'dark' }, first.revision);
  assert.equal(changed.values.theme, 'dark');
  await assert.rejects(settings.save({ 'push.quiet': true }, first.revision), { status: 409 });
  await assert.rejects(settings.save({ theme: 'purple' }, changed.revision), { status: 400 });
  await assert.rejects(settings.save({ unknown: true }, changed.revision), { status: 400 });
  assert.equal((await settings.get()).revision, changed.revision);
  const concurrent = await Promise.allSettled([
    settings.save({ 'push.quiet': true }, changed.revision), settings.save({ theme: 'light' }, changed.revision),
  ]);
  assert.equal(concurrent.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(concurrent.filter((result) => result.status === 'rejected').length, 1);
  const current = await settings.get();
  await assert.rejects(settings.save({ 'depth.mobile': '4' }, current.revision), { status: 400 });
  await assert.rejects(settings.save({ 'depth.desktop': 'all' }, current.revision), { status: 400 });
  const path = join(root, '.alpacawork', 'personal-settings.json');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  writeFileSync(path, '{bad');
  assert.throws(() => settings.get(), { status: 503 });
  assert.equal(savedLanguage(root), null);
}));

/** How a new snippet came: from the person, or from an AI (new to the person until a list shows it). */
const PERSON = { unseen: false, auto: false }, AI = { unseen: true, auto: true };
test('snippets keep one per key, change only what is named and refuse a save from an older list', synthetic(async (root) => {
  // A file's CRLF and last line break are not part of a text, however it is saved.
  assert.equal(snippetSetInput.parse({ text: 'a\r\nb\n', expectedRevision: 'r' }).text, 'a\nb');
  const snippets = createSnippets(root), empty = snippets.get();
  assert.deepEqual(empty.snippets, []);
  const added = await snippets.set({ key: 'Review', text: 'check it\ntwice', category: 'QA' }, empty.revision, PERSON);
  const review = added.snippets[0]!.id;
  // Without a key, any number of them.
  const second = await snippets.set({ text: 'open a PR', category: 'ｑａ' }, added.revision, PERSON);
  const pr = second.snippets[1]!.id;
  assert.deepEqual(second.snippets[1], { id: pr, key: null, text: 'open a PR', category: 'QA', addedAt: second.snippets[1]!.addedAt });
  const third = await snippets.set({ text: 'merge' }, second.revision, PERSON);
  await assert.rejects(snippets.set({ text: 'x' }, empty.revision, PERSON), { status: 409 });
  await assert.rejects(snippets.set({ key: 'ｒｅｖｉｅｗ', text: 'x' }, third.revision, PERSON), { status: 400 });
  await assert.rejects(snippets.set({ snippet: pr, key: 'REVIEW' }, third.revision, PERSON), { status: 400 });
  await assert.rejects(snippets.set({ key: 'pr' }, third.revision, PERSON), { status: 400 });
  await assert.rejects(snippets.set({ snippet: 'gone', text: 'x' }, third.revision, PERSON), { status: 400 });
  // A change keeps when the snippet was added.
  const renamed = await snippets.set({ snippet: review, key: 'check', category: null }, third.revision, PERSON);
  assert.deepEqual(renamed.snippets[0], { id: review, key: 'check', text: 'check it\ntwice', category: null, addedAt: added.snippets[0]!.addedAt });
  const bare = await snippets.set({ snippet: review, key: null }, renamed.revision, PERSON);
  assert.equal(bare.snippets[0]!.key, null);
  const left = await snippets.delete(review, bare.revision);
  assert.deepEqual(left.snippets.map(each => each.text), ['open a PR', 'merge']);
  await assert.rejects(snippets.delete(review, left.revision), { status: 400 });
  assert.deepEqual(createSnippets(root).get(), left);
}));

test('a snippet an AI adds is new until a list shows it, and each one put into the input is counted', synthetic(async root => {
  const snippets = createSnippets(root);
  assert.deepEqual(await snippets.mark({ seen: ['none'] }), snippets.get());
  assert.equal(snippets.revision(), null);
  const mine = await snippets.set({ text: 'Mine' }, snippets.get().revision, PERSON);
  const added = await snippets.set({ text: 'From an AI' }, mine.revision, AI);
  const [own, ai] = added.snippets.map(each => each.id) as [string, string];
  assert.deepEqual(added.snippets.map(each => each.unseen), [undefined, true]);
  await snippets.mark({ used: own });
  const used = await snippets.mark({ used: own, seen: ['gone'] });
  assert.notEqual(used.revision, added.revision);
  assert.deepEqual(used.snippets.map(({ uses, unseen }) => ({ uses, unseen })), [{ uses: 2, unseen: undefined }, { uses: undefined, unseen: true }]);
  // A change by an AI keeps what the person's lists counted and saw.
  const changed = await snippets.set({ snippet: own, text: 'Mine, changed' }, used.revision, AI);
  assert.deepEqual(changed.snippets[0], { id: own, key: null, text: 'Mine, changed', category: null, addedAt: mine.snippets[0]!.addedAt, uses: 2 });
  const seen = await snippets.mark({ seen: [ai] });
  assert.equal(seen.snippets[1]!.unseen, undefined);
  assert.equal((await snippets.mark({ seen: [ai] })).revision, seen.revision);
}));

test('snippet lists show short excerpts and full text is read by ID', synthetic(async root => {
  const snippets = createSnippets(root);
  const text = `${'㍿'.repeat(100)}\n  Confirm ＴＡＢ order\n${'続'.repeat(100)}`;
  const first = await snippets.set({ key: 'Review', category: 'Keyboard', text }, snippets.get().revision, PERSON);
  const all = await snippets.set({ text: 'Open the settings' }, first.revision, PERSON);
  const review = first.snippets[0]!;
  const list = snippets.list();
  const summary = { id: review.id, key: 'Review', category: 'Keyboard', excerpt: `${'㍿'.repeat(80)}…` };
  assert.deepEqual(list, { snippets: [summary, { id: all.snippets[1]!.id, key: null, category: null, excerpt: 'Open the settings' }],
    revision: all.revision });
  for (const query of ['  ；ｒＥＶ  ', 'ＢＯＡＲＤ'])
    assert.deepEqual(snippets.list(query), { snippets: [summary], revision: all.revision });
  const matching = snippets.list('confirm tab ORDER');
  assert.equal(matching.snippets.length, 1);
  assert.equal(matching.snippets[0]!.id, review.id);
  const excerpt = matching.snippets[0]!.excerpt;
  assert.match(excerpt, /^….*Confirm ＴＡＢ order.*…$/u);
  assert.ok([...excerpt].length <= 82);
  assert.deepEqual(snippets.list('missing'), { snippets: [], revision: all.revision });
  assert.deepEqual(snippets.get(review.id), { snippets: [review], revision: all.revision });
  assert.deepEqual(snippets.get(), all);
  assert.throws(() => snippets.get('missing'), { reason: { kind: 'snippet_not_found' } });
}));

test('snippet revision follows a save, a damaged file and a repair', synthetic(async root => {
  const snippets = createSnippets(root);
  assert.equal(snippets.revision(), null);
  const first = await snippets.set({ text: 'First' }, snippets.get().revision, PERSON);
  assert.equal(snippets.revision(), first.revision);
  const next = await snippets.set({ snippet: first.snippets[0]!.id, text: 'Other' }, first.revision, PERSON);
  assert.equal(snippets.revision(), next.revision);

  const path = join(root, '.alpacawork', 'snippets.json');
  const intact = readFileSync(path, 'utf8');
  writeFileSync(path, intact.replace('"version":1', '"version":2'));
  assert.equal(snippets.revision(), null);
  assert.throws(() => snippets.get(), { status: 503 });
  writeFileSync(path, intact);
  assert.equal(snippets.revision(), next.revision);
}));

test('a read that names no language saves nothing, so the screen still chooses its language from the browser', synthetic(async (root) => {
  const settings = createPersonSettings(root), path = join(root, '.alpacawork', 'personal-settings.json');
  const read = settings.get();
  assert.equal(read.values.language, 'en');
  assert.equal(existsSync(path), false);
  assert.equal(settings.get().revision, read.revision);
  assert.equal(await settings.initializeLanguage('*'), null);
  assert.equal(existsSync(path), false);
  // A save before the screen ever opened starts from that read's revision, and leaves the screen's language open.
  await assert.rejects(settings.save({ theme: 'dark' }, 'stale'), { status: 409 });
  const saved = await settings.save({ 'ai.language': 'fr-CA' }, (await settings.get()).revision);
  await settings.initializeLanguage('ja-JP,ja;q=0.9');
  const opened = settings.get();
  assert.equal(opened.values.language, 'ja');
  assert.equal(opened.values['ai.language'], 'fr-CA');
  assert.notEqual(opened.revision, saved.revision);
}));

test('a stored reply language is read in its canonical form, and one that is no tag leaves only itself unset', synthetic(async (root) => {
  const path = join(root, '.alpacawork', 'personal-settings.json');
  await createPersonSettings(root).initializeLanguage('en');
  const write = (tag: string) => writeFileSync(path, JSON.stringify({ version: 1, revision: 'r', value: { language: 'ja', 'ai.language': tag } }));
  write('ja-jp');
  assert.equal(createPersonSettings(root).values()['ai.language'], 'ja-JP');
  write('not a tag!');
  const values = createPersonSettings(root).values();
  assert.equal(values['ai.language'], null);
  assert.equal(values.language, 'ja');
}));

for (const invalid of [null, [], 'invalid', { theme: 'purple' }, { 'push.mutedUntil': 'broken' }])
  test(`corrupt current preferences are refused: ${JSON.stringify(invalid)}`, synthetic(async root => {
    await createPersonSettings(root).get();
    const path = join(root, '.alpacawork', 'personal-settings.json');
    const file = JSON.stringify({ version: 1, revision: 'fixture', value: invalid });
    writeFileSync(path, file);
    const settings = createPersonSettings(root);
    assert.throws(() => settings.get(), { status: 503 });
    assert.throws(() => settings.values(), { status: 503 });
    await assert.rejects(settings.save({ theme: 'light' }, 'fixture'), { status: 503 });
    assert.equal(readFileSync(path, 'utf8'), file, 'invalid settings must not be overwritten');
  }));

test('presence settings validate choices, time zones, and a nullable manual pause', synthetic(async root => {
  const settings = createPersonSettings(root);
  let current = await settings.get();
  assert.equal(current.values['push.awayAfter'], '5');
  assert.equal(current.values['push.mutedUntil'], null);
  assert.equal(current.values.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone, "the server computer's zone until one is chosen");
  current = await settings.save({ timezone: 'Asia/Tokyo' }, current.revision);
  current = await settings.save({ 'push.awayAfter': '2' }, current.revision);
  assert.equal(current.values.timezone, 'Asia/Tokyo');
  current = await settings.save({ 'push.quietFrom': '21:30' }, current.revision);
  const hourStart = Date.now();
  current = await settings.pause('hour');
  assert.ok(Date.parse(String(current.values['push.mutedUntil'])) >= hourStart + 60 * 60_000);
  assert.ok(Date.parse(String(current.values['push.mutedUntil'])) <= Date.now() + 60 * 60_000);
  const twoHoursStart = Date.now();
  current = await settings.pause('two-hours');
  assert.ok(Date.parse(String(current.values['push.mutedUntil'])) >= twoHoursStart + 2 * 60 * 60_000);
  assert.ok(Date.parse(String(current.values['push.mutedUntil'])) <= Date.now() + 2 * 60 * 60_000);
  const morningStart = Date.now();
  current = await settings.pause('morning');
  const morningEnd = Date.now();
  assert.ok([morningUntil(morningStart, current.values), morningUntil(morningEnd, current.values)]
    .includes(Date.parse(String(current.values['push.mutedUntil']))));
  current = await settings.resume();
  assert.equal(current.values['push.mutedUntil'], null);
  await assert.rejects(settings.save({ 'push.mutedUntil': '2026-10-14T22:00:00.000Z' }, current.revision), { status: 400 });
  await assert.rejects(settings.save({ 'push.mutedUntil': 'hour' }, current.revision), { status: 400 });
  await assert.rejects(settings.save({ 'push.mutedUntil': null }, current.revision), { status: 400 });
  await assert.rejects(settings.save({ 'push.quietResumedUntil': '2099-01-01T00:00:00.000Z' }, current.revision), { status: 400 });
  await assert.rejects(settings.save({ 'push.quietResumedUntil': null }, current.revision), { status: 400 });
  assert.equal((await settings.get()).revision, current.revision);
  await assert.rejects(settings.save({ 'push.awayAfter': '3' }, current.revision), { status: 400 });
  await assert.rejects(settings.save({ 'push.quietTo': '08:15' }, current.revision), { status: 400 });
  for (const timezone of ['Nowhere/Invalid', '+09:00', '-03:30'])
    await assert.rejects(settings.save({ timezone }, current.revision), { status: 400 });
  assert.equal((await settings.save({ timezone: 'asia/tokyo' }, current.revision)).values.timezone, 'Asia/Tokyo');
}));

test('one extra registration enables default, validation and saving without a keyed route', synthetic(async (root) => {
  const definitions: readonly SettingDefinition[] = [...personalSettings,
    { key: 'testExtra', group: 'display', owner: 'person', kind: 'toggle', defaultValue: false,
      labelKey: 'settings.personal.pushDone' }];
  await createPersonSettings(root).initializeLanguage('en-US');
  const settings = createPersonSettings(root, definitions);
  const first = settings.get();
  assert.equal(first.values.testExtra, false);
  const saved = await settings.save({ testExtra: true }, first.revision);
  assert.equal((await settings.get()).values.testExtra, true);
  await assert.rejects(settings.save({ testExtra: 'yes' }, saved.revision), { status: 400 });
}));

test('notice checkpoint and reads are separate from settings and require current revision', synthetic(async (root) => {
  const notices = createNoticeState(root);
  assert.deepEqual(await notices.get(), { state: null, revision: null });
  const baseline = { log: 1, state: 'todo' as const, body: '0123abcd', turnKey: null };
  const state = { version: 4 as const, checkpoint: { at: '2026-10-02T00:00:00.000Z', tasks: { T1: baseline } },
    reads: { T2: baseline } };
  const first = await notices.save(state, null);
  await assert.rejects(notices.save(state, null), { status: 409 });
  assert.equal((await notices.get()).revision, first.revision);
  assert.equal(statSync(join(root, '.alpacawork', 'notice-state.json')).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(root, '.alpacawork', 'notice-state.json'), 'utf8').includes('checkpoint'), true);
  await assert.rejects(notices.save({ ...state, checkpoint: { at: 'invalid', tasks: {} } }, first.revision));
  assert.equal((await notices.get()).revision, first.revision);
  writeFileSync(join(root, '.alpacawork', 'notice-state.json'), '{bad');
  await assert.rejects(notices.get(), { status: 503 });
}));

test('existing person files can be read while the RAW write lock is held', synthetic(async (root) => {
  const settings = createPersonSettings(root), notices = createNoticeState(root);
  await settings.initializeLanguage('en');
  await notices.save({ version: 4, checkpoint: { at: '2026-10-02T00:00:00.000Z', tasks: {} }, reads: {} }, null);
  const writer = new FileWriter(root);
  try {
    await writer.locked(async () => {
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          Promise.all([settings.get(), notices.get()]),
          new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error('person read waited for RAW lock')), 500); }),
        ]);
        assert.ok(result[0].revision);
        assert.ok(result[1].revision);
      } finally { clearTimeout(deadline); }
    });
  } finally { writer.close(); }
}));

// Each clock's next end: presence.test.ts › morning pause chooses the next 11:00.
test('morning pause persists the next quiet end', synthetic(async root => {
  const settings = createPersonSettings(root);
  let current = await settings.get();
  current = await settings.save({ 'push.quiet': true }, current.revision);
  current = await settings.save({ 'push.quietTo': '11:00' }, current.revision);
  const original = Date.now;
  Date.now = () => Date.parse('2026-10-16T23:30:00+09:00');
  try {
    const paused = await settings.pause('morning');
    const expected = new Date('2026-10-17T11:00:00+09:00').toISOString();
    assert.equal(paused.values['push.mutedUntil'], expected);
    assert.equal(createPersonSettings(root).values()['push.mutedUntil'], expected);
  } finally { Date.now = original; }
}));
