/** Single source of truth for alpacawork repository links and attribution metadata. */
const REPO_OWNER = 'alpacakit';
const REPO_NAME = 'alpacawork';
const REPO_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}`;
const AUTHOR = 'Masahiro Tonomura';

export const PROJECT_META = {
  name: REPO_NAME,
  author: AUTHOR,
  copyright: `Copyright © 2026 ${AUTHOR}`,
  repository: {
    owner: REPO_OWNER,
    name: REPO_NAME,
    url: REPO_URL,
  },
  homepageUrl: REPO_URL,
  issuesUrl: `${REPO_URL}/issues`,
  releasesUrl: `${REPO_URL}/releases`,
} as const;

export function releaseTagUrl(version: string): string {
  return `${PROJECT_META.releasesUrl}/tag/v${encodeURIComponent(version)}`;
}
