export function shouldWaitForServer(errorCode, isMainFrame) {
  // Chromium reports a cancellation as ERR_ABORTED, including superseded navigations.
  return isMainFrame && errorCode !== -3;
}
