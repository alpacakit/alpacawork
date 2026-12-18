import assert from 'node:assert/strict';
import { test } from 'node:test';
import { updateMessages, waitingScreenText } from '../src/messages.js';

test('the waiting screen distinguishes a local start, a saved connection, and a missing installation', () => {
  const text = {
    starting: 'Starting alpacawork',
    startingHint: 'It will open automatically when it’s ready.',
    connecting: 'Connecting to alpacawork',
    connectingHint: 'It will open automatically once connected.',
    setupTitle: 'Set up alpacawork',
    setupHint: 'Choose whether to run the AI on this PC or connect to another PC.',
    changeAddress: 'Change connection',
    startSetup: 'Start setup',
  };
  assert.deepEqual(waitingScreenText(text, ''), {
    title: text.starting,
    hint: text.startingHint,
    address: '',
    waiting: true,
    action: 'changeAddress',
  });
  assert.deepEqual(waitingScreenText(text, '', true), {
    title: text.setupTitle,
    hint: text.setupHint,
    address: '',
    waiting: false,
    action: 'startSetup',
  });
  assert.deepEqual(waitingScreenText(text, 'desk.example:8443'), {
    title: text.connecting,
    hint: text.connectingHint,
    address: 'desk.example:8443',
    waiting: true,
    action: 'changeAddress',
  });
  assert.deepEqual(waitingScreenText(text, 'desk.example:8443', true), {
    title: text.connecting,
    hint: text.connectingHint,
    address: 'desk.example:8443',
    waiting: true,
    action: 'changeAddress',
  });
});

test('the waiting page updates its server address and only offers actionable desktop updates', async () => {
  const elements = {
    'waiting-title': { textContent: '' },
    'waiting-hint': { textContent: '' },
    'waiting-address': { textContent: '', hidden: false },
    'waiting-spin': { hidden: false },
    message: { textContent: '' },
    'update-bar': { hidden: true },
    'update-message': { textContent: '' },
    'update-action': { hidden: false, addEventListener(_name, listener) { clickUpdate = listener; } },
    settings: { dataset: {}, textContent: '', className: '', addEventListener(_name, listener) { clickSettings = listener; } },
  };
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    location: globalThis.location,
  };
  let listener;
  let changeAppearance;
  let showUpdate;
  let clickUpdate;
  let clickSettings;
  let resolveDelayedCheck;
  let checkCalls = 0;
  const settingsCalls = [];
  const actions = [];
  try {
    globalThis.location = { search: '?lang=en&server=desk.example.invalid%3A8443' };
    globalThis.document = {
      documentElement: { lang: '', dataset: {} },
      querySelectorAll: () => [],
      getElementById: id => elements[id],
    };
    globalThis.window = {
      alpacaworkOnboarding: {
        checkConnection: () => {
          checkCalls += 1;
          if (checkCalls === 1) return Promise.resolve('notInstalled');
          return new Promise(resolve => { resolveDelayedCheck = resolve; });
        },
        openConnectionSettings: firstRun => { settingsCalls.push(firstRun); },
        onAppearanceChanged: fn => { changeAppearance = fn; },
        onCheckRequested: fn => { listener = fn; },
        updates: {
          subscribe: fn => { showUpdate = fn; },
          openDownload: () => actions.push('download'),
          applyNow: () => actions.push('restart'),
          check: () => actions.push('retry'),
        },
      },
      addEventListener() {},
      removeEventListener() {},
    };
    await import('../src/waiting.js');
    const remoteTitle = elements['waiting-title'].textContent;
    const remoteHint = elements['waiting-hint'].textContent;
    assert.notEqual(remoteTitle, '');
    assert.equal(elements['waiting-address'].textContent, 'desk.example.invalid:8443');
    assert.equal(elements['waiting-address'].hidden, false);

    listener('');
    await new Promise(resolve => setImmediate(resolve));
    assert.notEqual(elements['waiting-title'].textContent, remoteTitle);
    assert.notEqual(elements['waiting-hint'].textContent, remoteHint);
    assert.equal(elements['waiting-address'].textContent, '');
    assert.equal(elements['waiting-address'].hidden, true);
    assert.equal(elements['waiting-spin'].hidden, true);
    assert.equal(elements.settings.dataset.text, 'startSetup');
    assert.equal(elements.settings.className, 'primary left');
    assert.deepEqual(settingsCalls, [true]);
    clickSettings();
    assert.deepEqual(settingsCalls, [true, true]);

    listener('desk.example.invalid:8443');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(elements['waiting-title'].textContent, remoteTitle);
    assert.equal(elements['waiting-hint'].textContent, remoteHint);
    assert.equal(elements['waiting-address'].textContent, 'desk.example.invalid:8443');
    assert.equal(elements['waiting-address'].hidden, false);
    assert.equal(elements['waiting-spin'].hidden, false);
    assert.equal(elements.settings.dataset.text, 'changeAddress');
    assert.equal(elements.settings.className, 'quiet left');

    resolveDelayedCheck('notInstalled');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(elements['waiting-title'].textContent, remoteTitle);
    assert.equal(elements['waiting-address'].textContent, 'desk.example.invalid:8443');
    assert.equal(elements['waiting-spin'].hidden, false);
    assert.deepEqual(settingsCalls, [true, true]);
    clickSettings();
    assert.deepEqual(settingsCalls, [true, true, false]);

    for (const phase of [
      { kind: 'current' }, { kind: 'checking' }, { kind: 'downloading', version: '0.2.1' },
      { kind: 'failed', version: null, code: 'network' },
    ]) {
      showUpdate({ phase });
      assert.equal(elements['update-bar'].hidden, true);
    }
    for (const phase of [
      { kind: 'ready', version: '0.2.1', manualDownloadUrl: 'https://example.invalid' },
      { kind: 'ready', version: '0.2.1', manualDownloadUrl: null },
      { kind: 'failed', version: '0.2.1', code: 'signature' },
    ]) {
      showUpdate({ phase });
      assert.equal(elements['update-bar'].hidden, false);
      assert.equal(elements['update-action'].hidden, false);
      assert.ok(elements['update-message'].textContent);
      await clickUpdate();
    }
    assert.deepEqual(actions, ['download', 'restart', 'retry']);

    showUpdate({ phase: { kind: 'failed', version: '0.2.1', code: 'not-in-applications' } });
    assert.equal(elements['update-bar'].hidden, false);
    assert.equal(elements['update-action'].hidden, true);
    assert.equal(elements['update-message'].textContent, updateMessages.en.updateFailure['not-in-applications']);

    showUpdate({ phase: { kind: 'ready', version: '0.2.1', manualDownloadUrl: 'https://example.invalid' } });
    assert.equal(elements['update-action'].textContent, 'Download Update');
    changeAppearance({ language: 'ja', theme: 'dark' });
    assert.equal(globalThis.document.documentElement.lang, 'ja');
    assert.equal(globalThis.document.documentElement.dataset.theme, 'dark');
    assert.notEqual(elements['waiting-title'].textContent, remoteTitle);
    assert.match(elements['update-message'].textContent, /0\.2\.1/);
    assert.equal(elements['update-action'].textContent, updateMessages.ja.updateDownload);
    await clickUpdate();
    assert.equal(actions.at(-1), 'download');

    showUpdate({ phase: { kind: 'current' } });
    assert.equal(elements['update-bar'].hidden, true);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});
