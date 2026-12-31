import { applyAppearance, pageSettings } from './messages.js';
import { connectUpdateBar } from './update-bar.js';
const shell = window.alpacaworkOnboarding;
const params = new URLSearchParams(location.search);
const byId = (id) => document.getElementById(id);
const address = byId('address');
const addressMessage = byId('address-message');
const form = byId('remote');
const connect = byId('connect');
const steps = [...byId('steps').children];
const cancel = byId('cancel');
const language = byId('language');
const theme = byId('theme');
const settingsError = byId('appearance-error');
const guideError = byId('guide-error');
const screens = document.querySelectorAll('.screen');
let current;
let firstRun = params.get('firstRun') === '1';
if (!firstRun) {
  byId('welcome').dataset.text = 'changeAddress';
  byId('choose-hint').hidden = true;
  byId('appearance').hidden = true;
  settingsError.hidden = true;
}
let { text, locale } = pageSettings(params);
const setUpdateLocale = connectUpdateBar(shell.updates, locale);

function syncChoices() {
  language.value = locale;
  const selected = document.documentElement.dataset.theme;
  for (const option of theme.querySelectorAll('input')) option.checked = option.value === selected;
}

async function chooseAppearance(key, value) {
  settingsError.textContent = '';
  try {
    const selected = await shell.saveAppearance(key, value);
    ({ text, locale } = applyAppearance(selected.language, selected.theme));
    setUpdateLocale(locale);
  } catch {
    settingsError.textContent = text.appearanceFailed;
  }
  syncChoices();
}

language.addEventListener('change', () => void chooseAppearance('language', language.value));
theme.addEventListener('change', event => void chooseAppearance('theme', event.target.value));
syncChoices();

byId('guide').addEventListener('click', async event => {
  event.preventDefault();
  guideError.textContent = '';
  try {
    await shell.openServerGuide();
  } catch {
    guideError.textContent = text.guideFailed;
  }
});

function show(id, focus = true) {
  current = id;
  for (const screen of screens) screen.hidden = screen.id !== id;
  if (focus) byId(id).querySelector('h1').focus();
}

function showAddressError(message = '') {
  if (message) address.setAttribute('aria-invalid', 'true');
  else address.removeAttribute('aria-invalid');
  addressMessage.textContent = message;
}

function showRemote() {
  firstRun = false;
  showAddressError();
  guideError.textContent = '';
  show('remote');
}

async function closeSettings() {
  try {
    await shell.closeSettings();
  } catch {
    if (current === 'remote') showAddressError(text.unreachable);
    else showFailure('other');
  }
}

function showFailure(reason) {
  const unsupported = reason === 'unsupported';
  byId('failure-title').textContent = text[unsupported ? 'unsupported' : reason === 'stopped' ? 'startFailed' : 'failed'];
  byId('failure-hint').textContent = text[
    unsupported ? 'unsupportedHint' : ['disk', 'network', 'stopped'].includes(reason) ? reason : 'other'
  ];
  byId('log-error').textContent = '';
  byId('retry').hidden = unsupported;
  byId('fallback').hidden = !unsupported;
  show('failed');
}

/** Marks the steps before `step` done and `step` under way. The installer skips what an earlier run finished. */
function showStep(step) {
  const at = steps.findIndex(item => item.dataset.step === step);
  steps.forEach((item, index) => {
    item.dataset.state = index < at ? 'done' : index === at ? 'doing' : 'waiting';
    item.ariaCurrent = index === at ? 'step' : null;
  });
  byId('step').textContent = text[step] ?? '';
}

async function install() {
  const previous = current;
  showStep();
  cancel.disabled = false;
  show('installing');
  const result = await shell.installLocal(locale, showStep).catch(() => 'other');
  if (result === 'busy') {
    show(previous);
    return;
  }
  firstRun = false;
  if (result === 'done') {
    await closeSettings();
  } else if (result === 'cancelled') {
    show('choose');
  } else {
    showFailure(result);
  }
}

for (const button of document.querySelectorAll('[data-back]')) {
  button.addEventListener('click', () => show('choose'));
}
byId('local').addEventListener('click', install);
byId('retry').addEventListener('click', install);
byId('use-remote').addEventListener('click', showRemote);
byId('fallback').addEventListener('click', showRemote);
byId('log').addEventListener('click', async () => {
  byId('log-error').textContent = '';
  try {
    await shell.openInstallLog();
  } catch {
    byId('log-error').textContent = text.logFailed;
  }
});
cancel.addEventListener('click', async () => {
  cancel.disabled = true;
  try {
    await shell.cancelInstall();
  } catch {
    cancel.disabled = false;
  }
});

address.addEventListener('input', () => showAddressError());
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (connect.disabled) return;
  const url = address.value.trim();
  if (!url) {
    showAddressError(text.invalid);
    address.focus();
    return;
  }
  const previousMessage = addressMessage.textContent;
  showAddressError();
  const controls = form.querySelectorAll('button, input');
  for (const control of controls) control.disabled = true;
  connect.setAttribute('aria-busy', 'true');
  try {
    const result = await shell.connectServerUrl(url);
    if (result === 'busy') showAddressError(previousMessage);
    else if (result.issue) showAddressError(text[result.issue]);
    else if (result.connected) await closeSettings();
  } catch {
    showAddressError(text.unreachable);
  } finally {
    for (const control of controls) control.disabled = false;
    connect.removeAttribute('aria-busy');
    if (address.hasAttribute('aria-invalid')) address.focus();
  }
});

shell.onLocalServerConnected(() => {
  if ((firstRun && current === 'choose') || current === 'failed') void closeSettings();
});

byId('use-remote').disabled = true;
show('choose', false);
if (params.get('retry') === '1') void install();
shell.readServerUrl().then((url) => {
  if (url) address.value = url;
}).catch(() => {}).finally(() => {
  byId('use-remote').disabled = false;
});
