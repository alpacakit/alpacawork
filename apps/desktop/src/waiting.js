import { applyAppearance, pageSettings, waitingScreenText } from './messages.js';
import { connectUpdateBar } from './update-bar.js';
const shell = window.alpacaworkOnboarding;

const params = new URLSearchParams(location.search);
const initial = pageSettings(params);
let { text } = initial;
const setUpdateLocale = connectUpdateBar(shell.updates, initial.locale);
const waitingTitle = document.getElementById('waiting-title');
const waitingHint = document.getElementById('waiting-hint');
const waitingAddress = document.getElementById('waiting-address');
const waitingSpinner = document.getElementById('waiting-spin');
const message = document.getElementById('message');
const settings = document.getElementById('settings');

let target = params.get('server') ?? '';
let noInstallation = false;
let wake = new AbortController();

function render() {
  const copy = waitingScreenText(text, target, noInstallation);
  waitingTitle.textContent = copy.title;
  waitingHint.textContent = copy.hint;
  waitingAddress.textContent = copy.address;
  waitingAddress.hidden = !copy.address;
  waitingSpinner.hidden = !copy.waiting;
  settings.dataset.text = copy.action;
  settings.textContent = text[copy.action];
  settings.className = copy.waiting ? 'quiet left' : 'primary left';
}

render();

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

function onCheckRequested(server) {
  if (typeof server === 'string') {
    target = server;
    render();
  }
  retryNow();
}

async function checkUntilConnected() {
  // Wait for the main process to register this window before sending its first request.
  await waitForWake(wake.signal);
  window.addEventListener('online', retryNow);
  // A background restart must not open the first-run dialog over another app.
  let firstRunShown = params.get('background') === '1';
  let delay = 1000;
  while (true) {
    wake = new AbortController();
    const currentWake = wake;
    const result = await shell.checkConnection().catch(() => 'waiting');
    if (result === 'connected') break;
    // A delayed check must not replace a saved connection or reopen setup over it.
    if (!target && result !== 'busy') {
      noInstallation = result === 'notInstalled';
      render();
    }
    if (!target && noInstallation && !firstRunShown) {
      firstRunShown = true;
      await openSettings(true);
    }
    if (!currentWake.signal.aborted) {
      const timeout = AbortSignal.timeout(noInstallation && !target ? 3000 : delay);
      await waitForWake(AbortSignal.any([currentWake.signal, timeout]));
      delay = Math.min(delay * 2, 15_000);
    }
  }
  window.removeEventListener('online', retryNow);
}

shell.onAppearanceChanged(({ language, theme }) => {
  const appearance = applyAppearance(language, theme);
  text = appearance.text;
  setUpdateLocale(appearance.locale);
  render();
});
shell.onCheckRequested(onCheckRequested);
void checkUntilConnected();
settings.addEventListener('click', () => void openSettings(noInstallation));
