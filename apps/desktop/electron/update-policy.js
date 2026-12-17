export const idleSeconds = 300;
const hour = 60 * 60 * 1000;

export function supportsAutoInstall(platform) {
  return platform === 'darwin' || platform === 'win32';
}

export function manualDownloadUrl(version) {
  return 'https://github.com/alpacakit/alpacawork/releases/tag/v' + encodeURIComponent(version);
}

export function isIdle({ idleTime, locked }) {
  return locked || idleTime >= idleSeconds;
}

function isPast(since, now, hours) {
  return since !== null && now - Date.parse(since) >= hours * hour;
}

export function readyOverdue(downloadedAt, now) {
  return isPast(downloadedAt, now, 24);
}

export function checkOverdue(unreachableSince, now) {
  return isPast(unreachableSince, now, 48);
}

export function canInstallUpdate(state, { isInstalling, changingConnection }) {
  return state.supportsAutoInstall && state.phase.kind === 'ready' && state.phase.manualDownloadUrl === null &&
    !isInstalling && !changingConnection;
}

export function canConsiderAutoRestart(state, context) {
  return state.automatic && canInstallUpdate(state, context) && isIdle(context) &&
    !context.settingsOpen && !context.leaveDialogOpen;
}

export function canAutoRestart(state, context) {
  return canConsiderAutoRestart(state, context) && context.leaveStatus === 'safe';
}

export function isSuppressed(record, version) {
  return record.suppressedVersion !== null && record.suppressedVersion === version;
}

export function isPermanentFailure(code) {
  return code !== 'network';
}

export function classifyUpdateError(error) {
  const detail = [error?.code, error?.message].filter(Boolean).join(' ');
  if (/signature|signing|checksum|code signed|sha512|err_updater_invalid_signature/i.test(detail)) return 'signature';
  if (/ENOSPC|EDQUOT|not enough (?:disk )?space|no space left|disk full/i.test(detail)) return 'disk';
  if (/ENOTFOUND|EAI_AGAIN|ECONN\w+|EHOST\w+|ENET\w+|ETIMEDOUT|ERR_INTERNET|ERR_NETWORK|ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|ERR_(?:PROXY_)?TIMED_OUT|ERR_UPDATER_(?:NO_PUBLISHED_VERSIONS|LATEST_VERSION_NOT_FOUND|CHANNEL_FILE_NOT_FOUND)|network|rate limit|timed? ?out/i.test(detail) ||
      [404, 408, 429].includes(error?.statusCode) || error?.statusCode >= 500) return 'network';
  return 'other';
}
