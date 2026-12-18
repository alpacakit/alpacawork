import { PROJECT_META } from '@alpacawork/contract/project';

export function aboutPanelOptions(applicationVersion, text, iconPath) {
  return {
    applicationName: PROJECT_META.name,
    applicationVersion,
    // AppKit appends the build version in parentheses when it is set. Leaving it
    // empty keeps the app's own version as the only version shown.
    version: '',
    credits: text.aboutDescription,
    copyright: PROJECT_META.copyright,
    authors: [PROJECT_META.author],
    website: PROJECT_META.homepageUrl,
    ...(iconPath && { iconPath }),
  };
}
