import { messages } from './messages.js';

const { invoke } = window.__TAURI__.core;
const form = document.getElementById('connection-form');
const address = document.getElementById('address');
const notice = document.getElementById('notice');
const localHint = document.getElementById('local-hint');
const localMessage = document.getElementById('local-message');
const addressMessage = document.getElementById('address-message');
const local = document.getElementById('local');
const save = document.getElementById('save');
const cancel = document.getElementById('cancel');
const params = new URLSearchParams(location.search);
const requested = (params.get('lang') || navigator.language).split('-')[0].toLowerCase();
const language = Object.hasOwn(messages, requested) ? requested : 'en';
const text = messages[language];
// The locale names the desktop side uses for the server it sets up.
const setupLanguage = { en: 'en', ja: 'ja', es: 'es', pt: 'pt-BR', zh: 'zh-CN' }[language];

document.documentElement.lang = language;
const theme = params.get('theme');
if (theme === 'light' || theme === 'dark') document.documentElement.style.colorScheme = theme;
for (const id of ['title', 'address-label', 'local', 'cancel', 'save']) {
  document.getElementById(id).textContent = text[id];
}

// Setting up this computer is only offered where the desktop side can do it;
// elsewhere the button only reconnects to a local server that is already running.
let localSetup = false;
let busy = false;

function say(element, key, tone = 'error') {
  element.textContent = key && Object.hasOwn(text, key) ? text[key] : '';
  element.dataset.tone = tone;
}

function showIssue(issue, target = 'address') {
  address.setAttribute('aria-invalid', String(issue === 'invalid'));
  say(localMessage, target === 'local' ? issue : '');
  say(addressMessage, target === 'address' ? issue : '');
}

function setEditable(enabled) {
  address.disabled = local.disabled = save.disabled = cancel.disabled = !enabled;
}

async function close() {
  try {
    await invoke('close_connection_settings');
  } catch {
    showIssue('close');
  }
}

cancel.addEventListener('click', close);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.isComposing && !cancel.disabled) void close();
});

try {
  const { current, readFailed, localSetupSupported } = await invoke('read_server_url');
  localSetup = localSetupSupported === true;
  local.textContent = text[localSetup ? 'setupLocal' : 'local'];
  localHint.textContent = localSetup ? text.setupHint : '';
  localHint.hidden = !localSetup;
  address.value = current ?? '';
  setEditable(true);
  const issue = readFailed ? 'read' : params.get('issue') ?? '';
  // On first launch no server is a starting point, not a failure.
  if (issue === 'localUnavailable') {
    say(notice, localSetup ? 'firstRun' : 'localUnavailable', 'info');
    document.getElementById('title').focus();
  } else {
    showIssue(issue);
    if (current) {
      address.focus();
      address.select();
    } else {
      document.getElementById('title').focus();
    }
  }
} catch {
  showIssue('read');
}

/** Runs one connection change at a time; on failure the form stays open with the saved connection unchanged. */
async function connect(target, request) {
  if (busy) return;
  busy = true;
  setEditable(false);
  say(notice, '');
  showIssue('');
  if (target === 'local' && localSetup) say(localMessage, 'preparing', 'info');
  try {
    await request();
    await close();
  } catch (issue) {
    showIssue(failure(target, issue), target);
  } finally {
    busy = false;
    setEditable(true);
    (target === 'local' ? local : address).focus();
  }
}

// What the desktop side may reject with; anything else, such as an IPC fault, gets the general message.
const failures = new Set([
  'invalid', 'localUnavailable', 'open', 'navigate',
  'setupRuntime', 'setupUnavailable', 'setupSkills', 'setupInstall', 'setupBackend', 'setupStart', 'setupBusy',
]);

function failure(target, issue) {
  if (failures.has(issue)) return issue;
  return target === 'local' && localSetup && issue !== 'save' ? 'setupInstall' : 'saveFailed';
}

local.addEventListener('click', () => void connect('local', () => (localSetup
  ? invoke('use_local_server', { language: setupLanguage })
  : invoke('save_server_url', { url: null }))));
form.addEventListener('submit', event => {
  event.preventDefault();
  void connect('address', () => invoke('save_server_url', { url: address.value }));
});
