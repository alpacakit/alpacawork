import { connectionRequest, firstRunNotice, initialMethod, savedMethod } from './connection.js';
import { pageSettings } from './messages.js';

const { invoke } = window.__TAURI__.core;
const form = document.getElementById('connection-form');
const methods = document.getElementById('methods');
const address = document.getElementById('address');
const notice = document.getElementById('notice');
const message = document.getElementById('message');
const addressMessage = document.getElementById('address-message');
const save = document.getElementById('save');
const cancel = document.getElementById('cancel');
const params = new URLSearchParams(location.search);
const { text, locale: setupLanguage } = pageSettings(params);

for (const id of ['title', 'legend', 'auto', 'manual', 'setupLocal', 'cancel']) {
  document.getElementById(id).textContent = text[id];
}
for (const id of ['auto', 'manual', 'setup']) {
  document.getElementById(`${id}-hint`).textContent = text[`${id}Hint`];
}
for (const badge of document.querySelectorAll('.in-use')) badge.textContent = text.inUse;

let busy = false;

function say(element, key, tone = 'error') {
  element.textContent = key && Object.prototype.hasOwnProperty.call(text, key) ? text[key] : '';
  element.dataset.tone = tone;
}

// Address problems sit under the field; everything else under the choices, next to the button that caused it.
function showIssue(issue) {
  const addressIssue = issue === 'invalid' || issue === 'required';
  address.setAttribute('aria-invalid', String(addressIssue));
  say(addressMessage, addressIssue ? issue : '');
  say(message, addressIssue ? '' : issue);
}

function chosen() {
  return form.elements.method.value;
}

function radio(method) {
  return document.getElementById(`method-${method}`);
}

// The button says what it will do: setup installs, the other choices only save.
function showChoice() {
  save.textContent = text[chosen() === 'setup' ? 'setupSave' : 'save'];
  for (const option of methods.querySelectorAll('.method')) {
    option.dataset.chosen = String(option.dataset.method === chosen());
  }
}

function setEditable(enabled) {
  methods.disabled = save.disabled = cancel.disabled = !enabled;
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
form.addEventListener('change', showChoice);
// Clicking or typing in the address chooses it; passing through it with Tab does not.
for (const type of ['click', 'input']) {
  address.addEventListener(type, () => {
    radio('manual').checked = true;
    showChoice();
  });
}

try {
  const settings = await invoke('read_server_url');
  const localSetup = settings.localSetupSupported === true;
  const localDiscovery = settings.localDiscoverySupported === true;
  const issue = settings.readFailed ? 'read' : params.get('issue') ?? '';
  methods.querySelector('[data-method="setup"]').hidden = !localSetup;
  // Without a way to find a server on this computer, the form asks for its URL.
  methods.querySelector('[data-method="auto"]').hidden = !localDiscovery;
  const saved = savedMethod(settings);
  if (saved && issue !== 'localUnavailable') methods.querySelector(`[data-method="${saved}"] .in-use`).hidden = false;
  address.value = settings.current ?? '';
  radio(initialMethod({ ...settings, localSetup, localDiscovery, issue })).checked = true;
  showChoice();
  setEditable(true);
  // On first launch no server is a starting point, not a failure.
  if (issue === 'localUnavailable') {
    say(notice, firstRunNotice({ localSetup, localDiscovery }), 'info');
  } else {
    showIssue(issue);
  }
  document.getElementById('title').focus();
} catch {
  showIssue('read');
}

// What the desktop side may reject with; anything else, such as an IPC fault, gets the general message.
const failures = new Set([
  'invalid', 'localUnavailable', 'open', 'navigate',
  'setupRuntime', 'setupUnavailable', 'setupSkills', 'setupInstall', 'setupBackend', 'setupStart', 'setupBusy',
]);

function failure(method, issue) {
  if (failures.has(issue)) return issue;
  return method === 'setup' && issue !== 'save' ? 'setupInstall' : 'saveFailed';
}

/** Runs one connection change at a time; the form stays open if the command fails. */
async function connect() {
  if (busy) return;
  const method = chosen();
  const request = connectionRequest(method, address.value, setupLanguage);
  say(notice, '');
  if (request.issue) {
    showIssue(request.issue);
    address.focus();
    return;
  }
  busy = true;
  setEditable(false);
  showIssue('');
  if (method === 'setup') say(message, 'preparing', 'info');
  try {
    const changed = await invoke(request.command, request.args);
    if (changed) await close();
    else showIssue('');
  } catch (issue) {
    showIssue(failure(method, issue));
  } finally {
    busy = false;
    setEditable(true);
    (method === 'manual' ? address : radio(method)).focus();
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  void connect();
});
