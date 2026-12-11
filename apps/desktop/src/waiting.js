import { pageSettings } from './messages.js';

const { invoke } = window.__TAURI__.core;
const status = document.getElementById('status');
const state = document.getElementById('state');
const announce = document.getElementById('announce');
const message = document.getElementById('message');
const retry = document.getElementById('retry');
const settings = document.getElementById('settings');
const { text, locale, theme } = pageSettings(new URLSearchParams(location.search));

for (const id of ['waitingTitle', 'waitingHint', 'waitingSwitch', 'retry', 'settings']) {
  document.getElementById(id).textContent = text[id];
}
// Reserve the room of every state's words, so the row does not move when they change.
const states = ['waiting', 'trying', 'connected'];
for (const key of states) {
  const sizer = document.createElement('span');
  sizer.className = 'status-sizer';
  sizer.setAttribute('aria-hidden', 'true');
  sizer.textContent = text[key];
  document.getElementById('statusText').append(sizer);
}
document.getElementById('waitingTitle').focus();

// Screen readers hear a change only when it follows the person's own retry or the window is about to open;
// the automatic attempts every few seconds stay quiet, and the words on the screen say the same.
let announceNext = false;

function show(key) {
  state.textContent = text[key];
  status.dataset.state = key;
  if (key === 'connected' || announceNext) {
    announce.textContent = text[key];
    announceNext = key === 'trying';
  }
}

// One attempt at a time. Retry after 1 s, then double the wait up to 15 s;
// the button, the native menu and the network coming back start the next attempt early.
const longestWait = 15_000;
let wait = 1_000;
let timer;
let trying = false;
let connected = false;
let retryRequested = false;
let firstRunShown = false;

function scheduleNext() {
  timer = setTimeout(attempt, status.hidden ? 3000 : wait);
  wait = Math.min(wait * 2, longestWait);
}

async function checkConnection() {
  const result = await invoke('try_server_connection');
  if (result !== 'automatic') return result;
  const { state } = await invoke('local_server_status');
  return state === 'serving' ? 'connected' : state;
}

async function attempt() {
  if (trying || connected) return;
  clearTimeout(timer);
  trying = true;
  show('trying');
  // When connected, the desktop side has already sent the window to the server.
  const result = await checkConnection().catch(() => 'waiting');
  const needsAddress = result === 'notInstalled';
  if (needsAddress !== status.hidden) {
    document.getElementById('waitingTitle').textContent = text[needsAddress ? 'title' : 'waitingTitle'];
    document.getElementById('waitingHint').textContent = text[needsAddress ? 'required' : 'waitingHint'];
    document.getElementById('waitingSwitch').hidden = needsAddress;
    status.hidden = needsAddress;
    retry.hidden = needsAddress;
    settings.classList.toggle('primary', needsAddress);
    if (needsAddress) settings.focus();
  }
  if (needsAddress && !firstRunShown) {
    firstRunShown = true;
    await openSettings(true);
  }
  trying = false;
  connected = result === 'connected';
  if (connected) {
    show('connected');
    return;
  }
  if (!needsAddress) show('waiting');
  if (retryRequested) {
    retryRequested = false;
    void attempt();
  } else {
    scheduleNext();
  }
}

function retryNow() {
  if (trying) {
    retryRequested = true;
  } else {
    void attempt();
  }
}

function retryFromUser() {
  announceNext = true;
  retryNow();
}

retry.addEventListener('click', retryFromUser);
window.addEventListener('alpacawork:retry-connection', retryFromUser);
window.addEventListener('online', retryNow);

async function openSettings(firstRun) {
  message.textContent = '';
  const dark = theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  try {
    await invoke('open_waiting_connection_settings', { locale, dark, firstRun });
  } catch {
    message.textContent = text.settingsFailed;
  }
}

settings.addEventListener('click', () => void openSettings(status.hidden));

void attempt();
