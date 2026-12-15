import { webAddress } from './connection.js';

export function restrictPermissions(session, connectedOrigin) {
  function allowed(contents, permission, address, isMainFrame, microphoneOnly) {
    const origin = connectedOrigin(contents);
    return !!origin && isMainFrame === true && webAddress(address)?.origin === origin &&
      (permission === 'clipboard-sanitized-write' || (permission === 'media' && microphoneOnly));
  }

  session.setPermissionCheckHandler((contents, permission, origin, details) =>
    allowed(contents, permission, details.requestingUrl ?? origin, details.isMainFrame, details.mediaType === 'audio'));

  session.setPermissionRequestHandler((contents, permission, respond, details) =>
    respond(allowed(contents, permission, details.requestingUrl, details.isMainFrame,
      details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio')));
}
