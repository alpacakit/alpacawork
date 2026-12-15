import { pageSettings } from './messages.js';
const shell = window.alpacaworkOnboarding;

const { text } = pageSettings(new URLSearchParams(location.search));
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
  try {
    await shell.openConnectionSettings(firstRun);
  } catch {
    message.textContent = text.settingsFailed;
  }
}

async function attempt() {
  if (trying || connected) return;
  clearTimeout(timer);
  trying = true;
  // When connected, the desktop side has already sent the window to the server.
  const result = await shell.checkConnection().catch(() => 'waiting');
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
