import { pageSettings } from './messages.js';
const shell = window.alpacaworkOnboarding;
const params = new URLSearchParams(location.search);
const { text } = pageSettings(params);
const byId = id => document.getElementById(id);
/** Who owns the server on this PC: `app` (it goes too), `person` (it stays), or null when there is none. */
const server = params.get('server');
const folder = params.get('folder');
const deleteData = byId('delete-data');
const retry = byId('retry');

/** The title, what to do about it, and what becomes of data that was to go. */
const blocked = {
  agents: ['agentsWorking', ['agentsWorkingHint'], 'dataPending'],
  updating: ['serverUpdating', ['serverUpdatingHint'], 'dataPending'],
  // Without a server of its own, the app alone is all there was to remove.
  failed: ['uninstallFailed', ['uninstallFailedHint', ...(server === 'app' ? ['uninstallFailedAppOnly'] : []), 'uninstallFailedReuse'], 'dataUnfinished'],
};

function setLines(id, keys) {
  byId(id).replaceChildren(...keys.map(key => Object.assign(document.createElement('p'), { textContent: text[key] })));
}

function show(id) {
  for (const screen of document.querySelectorAll('.screen')) screen.hidden = screen.id !== id;
  byId(id).querySelector('h1').focus();
}

function offerGuide(screen) {
  byId(screen).querySelector('.server-guide').hidden = false;
}

function showBlocked(reason) {
  const [title, hints, dataGoing] = blocked[reason];
  byId('blocked-title').textContent = text[title];
  setLines('blocked-hint', hints);
  byId('blocked-data').hidden = server !== 'app';
  byId('data-plan').textContent = text[deleteData.checked ? dataGoing : 'dataKept'];
  byId('log-error').textContent = '';
  for (const part of document.querySelectorAll('[data-for]')) part.hidden = !part.dataset.for.split(' ').includes(reason);
  byId('app-only').hidden ||= server !== 'app';
  show('blocked');
}

function showDone({ serverStays, appStays }) {
  byId('done-title').textContent = text[appStays ? 'appLeft' : serverStays ? 'appUninstalled' : 'uninstalled'];
  setLines('done-hint', serverStays ? ['serverStays'] : ['serverGone', ...(deleteData.checked ? ['dataGone'] : [])]);
  if (serverStays) offerGuide('done');
  byId('app-stays').hidden = !appStays;
  // The app alone went, so what was to go with the server did not.
  byId('kept-data').textContent = text[deleteData.checked ? 'dataNotDeleted' : 'dataKept'];
  byId('kept-next').hidden = deleteData.checked;
  byId('kept').hidden = server !== 'app' || deleteData.checked && !serverStays;
  show('done');
}

async function run(options) {
  const previous = [...document.querySelectorAll('.screen')].find(screen => !screen.hidden).id;
  retry.onclick = () => run(options);
  show('running');
  const result = await shell.uninstall({ deleteData: deleteData.checked, ...options }).catch(() => ({ blocked: 'failed' }));
  if (result === 'busy') show(previous);
  else if (result.blocked) showBlocked(result.blocked);
  else showDone(result);
}

/** Do `action`, and say so beside it when it fails. */
async function attempt(action, error, message) {
  error.textContent = '';
  try {
    await action();
  } catch {
    error.textContent = message;
  }
}

byId('confirm-hint').textContent = text[server === 'app' ? 'uninstallEverything'
  : server === 'person' ? 'uninstallKeepsServer' : params.get('remote') ? 'uninstallKeepsRemote' : 'uninstallApp'];
if (server === 'person') offerGuide('confirm');
byId('data').hidden = server !== 'app';
for (const id of ['data-folder', 'planned-folder', 'kept-folder']) byId(id).textContent = folder ?? '';
function syncData() {
  byId('data-hint').textContent = deleteData.checked ? text.dataLost : text.dataStays;
}
deleteData.addEventListener('change', syncData);
syncData();

byId('uninstall').addEventListener('click', () => run({}));
byId('stop').addEventListener('click', () => run({ stopAgents: true }));
byId('app-only').addEventListener('click', () => run({ appOnly: true }));
byId('log').addEventListener('click', () => attempt(shell.openInstallLog, byId('log-error'), text.logFailed));
byId('open-folder').addEventListener('click', () => attempt(shell.openDataFolder, byId('folder-error'), text.openFolderFailed));
for (const guide of document.querySelectorAll('.server-guide')) {
  guide.querySelector('a').addEventListener('click', event => {
    event.preventDefault();
    void attempt(shell.openUninstallGuide, guide.closest('.screen').querySelector('.msg'), text.uninstallGuideFailed);
  });
}
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => void shell.closeUninstall());
