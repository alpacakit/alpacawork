import { pageSettings, waitingScreenText } from './messages.js';
const shell = window.alpacaworkOnboarding;

const params = new URLSearchParams(location.search);
const { text } = pageSettings(params);
const copy = waitingScreenText(text, params.get('server') ?? '');
document.getElementById('waiting-title').textContent = copy.title;
document.getElementById('waiting-hint').textContent = copy.hint;
const waitingAddress = document.getElementById('waiting-address');
waitingAddress.textContent = copy.address;
waitingAddress.hidden = !copy.address;
const message = document.getElementById('message');
let noInstallation = false;
let wake = new AbortController();

async function openSettings(firstRun) {
  message.textContent = '';
  try {
    await shell.openConnectionSettings(firstRun);
  } catch {
    message.textContent = text.settingsFailed;
  }
}

function waitForWake(signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
}

function retryNow() {
  wake.abort();
}

async function checkUntilConnected() {
  // Wait for the main process to register this window before sending its first request.
  await waitForWake(wake.signal);
  window.addEventListener('online', retryNow);
  let firstRunShown = false;
  let delay = 1000;
  while (true) {
    wake = new AbortController();
    const result = await shell.checkConnection().catch(() => 'waiting');
    if (result === 'connected') break;
    if (result !== 'busy') noInstallation = result === 'notInstalled';
    if (noInstallation && !firstRunShown) {
      firstRunShown = true;
      await openSettings(true);
    }
    if (!wake.signal.aborted) {
      const timeout = AbortSignal.timeout(noInstallation ? 3000 : delay);
      await waitForWake(AbortSignal.any([wake.signal, timeout]));
      delay = Math.min(delay * 2, 15_000);
    }
  }
  window.removeEventListener('online', retryNow);
}

shell.onCheckRequested(retryNow);
void checkUntilConnected();
document.getElementById('settings').addEventListener('click', () => void openSettings(noInstallation));
