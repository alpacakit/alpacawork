import { pageSettings, waitingScreenText } from './messages.js';
import { connectUpdateBar } from './update-bar.js';
const shell = window.alpacaworkOnboarding;

const params = new URLSearchParams(location.search);
const { text, locale } = pageSettings(params);
connectUpdateBar(shell.updates, locale);
const waitingTitle = document.getElementById('waiting-title');
const waitingHint = document.getElementById('waiting-hint');
const waitingAddress = document.getElementById('waiting-address');
const waitingSpinner = document.getElementById('waiting-spin');
const message = document.getElementById('message');
const settings = document.getElementById('settings');
const retry = document.getElementById('retry');
// A server that is on its way up answers well within this.
const startPatience = 10_000;

let target = params.get('server') ?? '';
let stoppedSince = null;
let startFailed = false;
let wake = new AbortController();

function render() {
  const copy = waitingScreenText(text, target, { startFailed });
  waitingTitle.textContent = copy.title;
  waitingHint.textContent = copy.hint;
  waitingAddress.textContent = copy.address;
  waitingAddress.hidden = !copy.address;
  waitingSpinner.hidden = !copy.waiting;
  retry.hidden = !copy.retry;
}

render();

async function openSettings(options) {
  message.textContent = '';
  try {
    await shell.openConnectionSettings(options);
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

function onCheckRequested(server) {
  if (typeof server === 'string') target = server;
  stoppedSince = null;
  startFailed = false;
  render();
  retryNow();
}

async function checkUntilConnected() {
  // Wait for the main process to register this window before sending its first request.
  await waitForWake(wake.signal);
  window.addEventListener('online', retryNow);
  let delay = 1000;
  while (true) {
    wake = new AbortController();
    const result = await shell.checkConnection().catch(() => 'waiting');
    if (result === 'connected') break;
    if (wake.signal.aborted) continue;
    if (!target) {
      stoppedSince = result === 'stopped' ? stoppedSince ?? performance.now() : null;
      startFailed = stoppedSince !== null && performance.now() - stoppedSince >= startPatience;
      render();
    }
    if (!wake.signal.aborted) {
      const patienceLeft = stoppedSince === null || startFailed ? Infinity : stoppedSince + startPatience - performance.now();
      const timeout = AbortSignal.timeout(Math.ceil(Math.max(0, Math.min(delay, patienceLeft))));
      await waitForWake(AbortSignal.any([wake.signal, timeout]));
      delay = Math.min(delay * 2, 15_000);
    }
  }
  window.removeEventListener('online', retryNow);
}

shell.onCheckRequested(onCheckRequested);
void checkUntilConnected();
settings.addEventListener('click', () => void openSettings());
retry.addEventListener('click', () => void openSettings({ retry: true }));
