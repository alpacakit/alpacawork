const applicationName = 'alpacawork';
const copyright = 'Copyright © alpacakit';

export function aboutPanelOptions(applicationVersion, text) {
  return {
    applicationName,
    applicationVersion,
    // AppKit appends the build version in parentheses when it is set. Leaving it
    // empty keeps the app's own version as the only version shown.
    version: '',
    credits: text.aboutKind,
    copyright,
  };
}
