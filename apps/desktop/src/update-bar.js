import { updateMessages } from './messages.js';

function updateBarContent(phase, text) {
  if (phase.kind === 'ready') {
    const download = phase.manualDownloadUrl !== null;
    return {
      message: text.updateReady.replace('{version}', () => phase.version),
      label: download ? text.updateDownload : text.updateRestart,
      action: download ? 'openDownload' : 'applyNow',
    };
  }
  if (phase.kind === 'failed' && phase.code !== 'network') {
    return { message: text.updateFailure[phase.code], label: text.updateRetry, action: 'check' };
  }
  return null;
}

export function connectUpdateBar(updates, locale) {
  const bar = document.getElementById('update-bar');
  const message = document.getElementById('update-message');
  const button = document.getElementById('update-action');
  const text = updateMessages[locale];
  let action;
  let busy = false;

  function show({ phase }) {
    const content = updateBarContent(phase, text);
    bar.hidden = content === null;
    action = content?.action;
    if (content) {
      message.textContent = content.message;
      button.textContent = content.label;
    }
  }

  const unsubscribe = updates.subscribe(show);
  // The main process sends the initial state when it presents the window.
  window.addEventListener('pagehide', unsubscribe, { once: true });

  button.addEventListener('click', async () => {
    if (busy || !action) return;
    button.disabled = busy = true;
    try {
      await updates[action]();
    } catch (error) {
      console.error(error);
      message.textContent = text.updateFailed;
    } finally {
      button.disabled = busy = false;
    }
  });
}
