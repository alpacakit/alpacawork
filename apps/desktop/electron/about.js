import pkg from '../package.json' with { type: 'json' };

const copyright = 'Copyright © 2026 Masahiro Tonomura';

export function aboutPanelOptions(applicationVersion, text, iconPath) {
  return {
    applicationName: pkg.productName,
    applicationVersion,
    // AppKit appends the build version in parentheses when it is set. Leaving it
    // empty keeps the app's own version as the only version shown.
    version: '',
    credits: text.aboutDescription,
    copyright,
    authors: [pkg.author],
    website: pkg.homepage,
    ...(iconPath && { iconPath }),
  };
}
