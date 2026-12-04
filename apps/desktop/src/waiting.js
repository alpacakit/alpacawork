import { pageSettings } from './messages.js';

const { invoke } = window.__TAURI__.core;
const state = document.getElementById('state');
const message = document.getElementById('message');
const retry = document.getElementById('retry');
const settings = document.getElementById('settings');
const { text, locale, theme } = pageSettings(new URLSearchParams(location.search));

for (const id of ['waitingTitle', 'waitingHint', 'retry', 'settings']) {
  document.getElementById(id).textContent = text[id];
}
document.getElementById('waitingTitle').focus();

function show(key) {
  state.textContent = text[key];
  state.dataset.state = key;
}

// One attempt at a time. Retry after 1 s, then double the wait up to 15 s;
// the button, the native menu and the network coming back start the next attempt early.
const longestWait = 15_000;
let wait = 1_000;
let timer;
let trying = false;
let connected = false;
let retryRequested = false;

function scheduleNext() {
  timer = setTimeout(attempt, wait);
  wait = Math.min(wait * 2, longestWait);
}

async function attempt() {
  if (trying || connected) return;
  clearTimeout(timer);
  trying = true;
  show('trying');
  try {
    // On true the desktop side has already sent the window to the server.
    connected = await invoke('try_server_connection') === true;
  } catch {
    connected = false;
  }
  trying = false;
  if (connected) {
    show('connected');
    return;
  }
  show('waiting');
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

retry.addEventListener('click', retryNow);
window.addEventListener('alpacawork:retry-connection', retryNow);
window.addEventListener('online', retryNow);

settings.addEventListener('click', async () => {
  message.textContent = '';
  const dark = theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  try {
    await invoke('open_waiting_connection_settings', { locale, dark });
  } catch {
    message.textContent = text.settingsFailed;
  }
});

void attempt();
