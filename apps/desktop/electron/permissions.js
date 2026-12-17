import { webAddress } from './connection.js';

export function workspacePermission(origin, permission, address, isMainFrame, microphoneOnly) {
  return !!origin && isMainFrame === true && webAddress(address)?.origin === origin &&
    (permission === 'clipboard-sanitized-write' || permission === 'fullscreen' ||
      (permission === 'media' && microphoneOnly === true));
}

export function restrictPermissions(session, connectedOrigin) {
  session.setPermissionCheckHandler((contents, permission, origin, details) =>
    workspacePermission(connectedOrigin(contents), permission, details.requestingUrl ?? origin,
      details.isMainFrame, details.mediaType === 'audio'));

  session.setPermissionRequestHandler((contents, permission, respond, details) =>
    respond(workspacePermission(connectedOrigin(contents), permission, details.requestingUrl, details.isMainFrame,
      details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio')));
}
