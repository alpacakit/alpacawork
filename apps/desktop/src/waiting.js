import { pageSettings } from './messages.js';
import * as shell from './shell.js';

const { text, locale, theme } = pageSettings(new URLSearchParams(location.search));
const message = document.getElementById('message');
let noInstallation = false;
let firstRunShown = false;
let timer;
let wait = 1000;
let trying = false;
let connected = false;
let retryRequested = false;

async function openSettings(firstRun) {
  message.textContent = '';
  const dark = theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  try {
    await shell.openConnectionSettings({ locale, dark, firstRun });
  } catch {
    message.textContent = text.settingsFailed;
  }
}

async function checkConnection() {
  const result = await shell.tryServerConnection();
  if (result !== 'automatic') return result;
  const { state } = await shell.localServerStatus();
  return state === 'serving' ? 'connected' : state;
}

async function attempt() {
  if (trying || connected) return;
  clearTimeout(timer);
  trying = true;
  // When connected, the desktop side has already sent the window to the server.
  const result = await checkConnection().catch(() => 'waiting');
  noInstallation = result === 'notInstalled';
  if (noInstallation && !firstRunShown) {
    firstRunShown = true;
    await openSettings(true);
  }
  trying = false;
  connected = result === 'connected';
  if (connected) return;
  if (retryRequested) {
    retryRequested = false;
    void attempt();
  } else {
    timer = setTimeout(attempt, noInstallation ? 3000 : wait);
    wait = Math.min(wait * 2, 15_000);
  }
}

function retryNow() {
  if (trying) retryRequested = true;
  else void attempt();
}

shell.onRetryConnection(retryNow);
window.addEventListener('online', retryNow);
document.getElementById('settings').addEventListener('click', () => void openSettings(noInstallation));
void attempt();
