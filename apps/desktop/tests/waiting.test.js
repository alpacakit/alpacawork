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
    startFailed: "alpacawork couldn't start",
    startFailedHint: 'Try again.',
  };
  assert.deepEqual(waitingScreenText(text, ''), {
    title: text.starting,
    hint: text.startingHint,
    address: '',
    waiting: true,
    action: 'changeAddress',
  });
  assert.deepEqual(waitingScreenText(text, '', { noInstallation: true }), {
    title: text.setupTitle,
    hint: text.setupHint,
    address: '',
    waiting: false,
    action: 'startSetup',
  });
  assert.deepEqual(waitingScreenText(text, '', { startFailed: true }), {
    title: text.startFailed,
    hint: text.startFailedHint,
    address: '',
    waiting: false,
    action: 'changeAddress',
    retry: true,
  });
  assert.deepEqual(waitingScreenText(text, 'desk.example:8443'), {
    title: text.connecting,
    hint: text.connectingHint,
    address: 'desk.example:8443',
    waiting: true,
    action: 'changeAddress',
  });
  assert.deepEqual(waitingScreenText(text, 'desk.example:8443', { noInstallation: true, startFailed: true }), {
    title: text.connecting,
    hint: text.connectingHint,
    address: 'desk.example:8443',
    waiting: true,
    action: 'changeAddress',
  });
});

test('the waiting page updates its server address and only offers actionable desktop updates', async context => {
  const elements = {
    'waiting-title': { textContent: '' },
    'waiting-hint': { textContent: '' },
    'waiting-address': { textContent: '', hidden: false },
    'waiting-spin': { hidden: false },
    message: { textContent: '' },
    retry: { hidden: true, addEventListener(_name, listener) { clickRetry = listener; } },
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
  let clickRetry;
  let checkNow;
  let resolveDelayedCheck;
  let checkCalls = 0;
  let localState = null;
  let now = 0;
  context.mock.method(performance, 'now', () => now);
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
          if (localState) return Promise.resolve(localState);
          if (checkCalls === 1) return Promise.resolve('notInstalled');
          return new Promise(resolve => { resolveDelayedCheck = resolve; });
        },
        openConnectionSettings: options => { settingsCalls.push(options); },
        onAppearanceChanged: fn => { changeAppearance = fn; },
        onCheckRequested: fn => { listener = fn; },
        updates: {
          subscribe: fn => { showUpdate = fn; },
          openDownload: () => actions.push('download'),
          applyNow: () => actions.push('restart'),
          check: () => actions.push('retry'),
        },
      },
      addEventListener(_name, listener) { checkNow = listener; },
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
    assert.deepEqual(settingsCalls, [{ firstRun: true }]);
    clickSettings();
    assert.deepEqual(settingsCalls, [{ firstRun: true }, { firstRun: true }]);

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
    assert.deepEqual(settingsCalls, [{ firstRun: true }, { firstRun: true }]);
    clickSettings();
    assert.deepEqual(settingsCalls, [{ firstRun: true }, { firstRun: true }, { firstRun: false }]);

    localState = 'stopped';
    const settle = () => new Promise(resolve => setImmediate(resolve));
    listener('');
    resolveDelayedCheck('waiting');
    await settle();
    assert.equal(elements['waiting-spin'].hidden, false);
    assert.equal(elements.retry.hidden, true);
    now += 10_000;
    checkNow();
    await settle();
    assert.equal(elements['waiting-spin'].hidden, true);
    assert.equal(elements.retry.hidden, false);
    clickRetry();
    assert.deepEqual(settingsCalls.at(-1), { retry: true });
    localState = 'busy';
    checkNow();
    await settle();
    assert.equal(elements.retry.hidden, true, 'setup running again clears the failure');
    now += 60_000;
    checkNow();
    await settle();
    assert.equal(elements.retry.hidden, true, 'setup may take longer than an ordinary start');
    localState = 'stopped';
    checkNow();
    await settle();
    assert.equal(elements.retry.hidden, true, 'the wait starts again after setup ends');
    now += 10_000;
    checkNow();
    await settle();
    assert.equal(elements.retry.hidden, false);
    listener('');
    assert.equal(elements.retry.hidden, true);
    await settle();
    localState = null;
    listener('desk.example.invalid:8443');
    await settle();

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
