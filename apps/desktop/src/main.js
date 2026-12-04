import { messages } from './messages.js';

const { invoke } = window.__TAURI__.core;
const form = document.getElementById('connection-form');
const address = document.getElementById('address');
const error = document.getElementById('error');
const local = document.getElementById('local');
const save = document.getElementById('save');
const cancel = document.getElementById('cancel');
const params = new URLSearchParams(location.search);
const requested = (params.get('lang') || navigator.language).split('-')[0].toLowerCase();
const language = Object.hasOwn(messages, requested) ? requested : 'en';
const text = messages[language];
address.placeholder = text.automatic;

document.documentElement.lang = language;
const theme = params.get('theme');
if (theme === 'light' || theme === 'dark') document.documentElement.style.colorScheme = theme;
for (const id of ['title', 'address-label', 'local', 'cancel', 'save']) {
  document.getElementById(id).textContent = text[id];
}

function showIssue(issue) {
  const invalid = issue === 'invalid';
  address.setAttribute('aria-invalid', String(invalid));
  error.textContent = Object.hasOwn(text, issue) ? text[issue] : '';
}

function setEditable(enabled) {
  address.disabled = local.disabled = save.disabled = !enabled;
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
  const { current, readFailed } = await invoke('read_server_url');
  address.value = current ?? '';
  setEditable(true);
  showIssue(readFailed ? 'read' : params.get('issue') ?? '');
  address.focus();
  address.select();
} catch {
  showIssue('read');
}

async function connect(url) {
  if (save.disabled) return;
  setEditable(false);
  cancel.disabled = true;
  showIssue('');
  try {
    await invoke('save_server_url', { url });
    await close();
  } catch (issue) {
    showIssue(issue === 'save' || !Object.hasOwn(text, issue) ? 'saveFailed' : issue);
  } finally {
    cancel.disabled = false;
    setEditable(true);
    address.focus();
  }
}

local.addEventListener('click', () => void connect(null));
form.addEventListener('submit', event => {
  event.preventDefault();
  void connect(address.value);
});
