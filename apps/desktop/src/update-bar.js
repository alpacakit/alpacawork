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
    if (phase.code === 'not-in-applications') {
      return { message: text.updateFailure[phase.code], label: null, action: null };
    }
    return { message: text.updateFailure[phase.code], label: text.updateRetry, action: 'check' };
  }
  return null;
}

export function connectUpdateBar(updates, locale) {
  const bar = document.getElementById('update-bar');
  const message = document.getElementById('update-message');
  const button = document.getElementById('update-action');
  let phase = { kind: 'current' };
  let action;
  let actionFailed = false;
  let busy = false;

  function render() {
    const text = updateMessages[locale];
    const content = updateBarContent(phase, text);
    bar.hidden = content === null;
    action = content?.action;
    if (content) {
      message.textContent = actionFailed ? text.updateFailed : content.message;
      button.hidden = !content.action;
      if (content.label) button.textContent = content.label;
    }
  }

  const unsubscribe = updates.subscribe(state => {
    phase = state.phase;
    actionFailed = false;
    render();
  });
  // The main process sends the initial state when it presents the window.
  window.addEventListener('pagehide', unsubscribe, { once: true });

  button.addEventListener('click', async () => {
    if (busy || !action) return;
    const offered = phase;
    button.disabled = busy = true;
    actionFailed = false;
    render();
    try {
      await updates[action]();
    } catch (error) {
      console.error(error);
      if (phase === offered) {
        actionFailed = true;
        render();
      }
    } finally {
      button.disabled = busy = false;
    }
  });

  return nextLocale => {
    locale = nextLocale;
    render();
  };
}
