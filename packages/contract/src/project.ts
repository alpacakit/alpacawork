/** Single source of truth for alpacawork repository links and attribution metadata. */
export const PROJECT_META = {
  name: 'alpacawork',
  author: 'Masahiro Tonomura',
  copyright: 'Copyright © 2026 Masahiro Tonomura',
  repository: {
    owner: 'alpacakit',
    name: 'alpacawork',
    url: 'https://github.com/alpacakit/alpacawork',
  },
  homepageUrl: 'https://github.com/alpacakit/alpacawork',
  issuesUrl: 'https://github.com/alpacakit/alpacawork/issues',
  releasesUrl: 'https://github.com/alpacakit/alpacawork/releases',
} as const;

export function releaseTagUrl(version: string): string {
  return `${PROJECT_META.releasesUrl}/tag/v${encodeURIComponent(version)}`;
}
