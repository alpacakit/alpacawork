import { pageSettings } from './messages.js';
const shell = window.alpacaworkOnboarding;
const params = new URLSearchParams(location.search);
const { text, locale } = pageSettings(params);
const byId = (id) => document.getElementById(id);
const address = byId('address');
const form = byId('remote');
const connect = byId('connect');
const progress = byId('progress');
const cancel = byId('cancel');
const screens = document.querySelectorAll('.screen');
let current;
let firstRun = params.get('firstRun') === '1';

function show(id, focus = true) {
  current = id;
  for (const screen of screens) screen.hidden = screen.id !== id;
  if (focus) byId(id).querySelector('h1').focus();
}

function showAddressError(reason) {
  const message = reason ? text[reason] : '';
  if (message) address.setAttribute('aria-invalid', 'true');
  else address.removeAttribute('aria-invalid');
  byId('address-message').textContent = message;
}

function showRemote() {
  firstRun = false;
  showAddressError();
  show('remote');
}

async function closeSettings() {
  try {
    await shell.closeSettings();
  } catch {
    if (current === 'remote') showAddressError('unreachable');
    else showFailure('other');
  }
}

function showFailure(reason) {
  const unsupported = reason === 'unsupported';
  byId('failure-title').textContent = text[unsupported ? 'unsupported' : 'failed'];
  byId('failure-hint').textContent = text[
    unsupported ? 'unsupportedHint' : ['disk', 'network'].includes(reason) ? reason : 'other'
  ];
  byId('log-error').textContent = '';
  byId('retry').hidden = unsupported;
  byId('fallback').hidden = !unsupported;
  show('failed');
}

const steps = { download: 42, install: 67, setup: 90 };

async function install() {
  const previous = current;
  progress.removeAttribute('value');
  byId('step').textContent = '';
  cancel.disabled = false;
  show('installing');
  const result = await shell.installLocal(locale, (step) => {
    progress.value = steps[step];
    byId('step').textContent = text[step];
  }).catch(() => 'other');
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
    showAddressError('invalid');
    address.focus();
    return;
  }
  showAddressError();
  const controls = form.querySelectorAll('button, input');
  for (const control of controls) control.disabled = true;
  connect.querySelector('.spin').hidden = false;
  try {
    const result = await shell.connectServerUrl(url);
    if (result.issue) showAddressError(result.issue);
    else if (result.connected) await closeSettings();
  } catch {
    showAddressError('unreachable');
  } finally {
    for (const control of controls) control.disabled = false;
    connect.querySelector('.spin').hidden = true;
    if (address.hasAttribute('aria-invalid')) address.focus();
  }
});

shell.onLocalServerConnected(() => {
  if (firstRun && current === 'choose') void closeSettings();
});

byId('use-remote').disabled = true;
show('choose', false);
shell.readServerUrl().then((url) => {
  if (url) address.value = url;
}).catch(() => {}).finally(() => {
  byId('use-remote').disabled = false;
});
