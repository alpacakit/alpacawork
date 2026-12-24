import { prLinks } from './references.js';

const fullSha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const githubName = /^[A-Za-z0-9_.-]+$/;
const invalidGitName = /^(?:\.|\.\.)$/;

/**
 * The canonical GitHub repository path (`owner/repo`) of a trusted GitHub remote URL, or null for any other
 * remote. Only the URL text is read: no command runs and no network is touched.
 */
export function githubRepository(repo: string | null | undefined): string | null {
  if (!repo) return null;
  const text = repo.trim();
  const fromPath = (path: string) => {
    const trimmed = path.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '').split('/');
    if (trimmed.length !== 2) return null;
    const [owner, name] = trimmed as [string, string];
    if (!githubName.test(owner) || !githubName.test(name) || invalidGitName.test(owner) || invalidGitName.test(name)) return null;
    return `${owner}/${name}`.toLowerCase();
  };
  try {
    const url = new URL(text);
    if (url.hostname.toLowerCase() !== 'github.com' || url.port !== '' || url.username !== '' || url.password !== '' ||
        (url.protocol !== 'https:' && url.protocol !== 'http:')) return null;
    if (url.search || url.hash) return null;
    return fromPath(url.pathname);
  } catch {
    const ssh = /^git@github\.com:([^/\s]+)\/([^/\s]+)$/i.exec(text);
    if (!ssh) return null;
    const path = fromPath(`${ssh[1]}/${ssh[2]}`);
    return path?.toLowerCase() ?? null;
  }
}

/** A link to the full commit when the repository is GitHub and the SHA is complete; otherwise no link. */
export function commitUrl(repo: string | null | undefined, ref: string): string | null {
  const sha = ref.toLowerCase();
  if (!fullSha.test(sha)) return null;
  const repository = githubRepository(repo);
  return repository ? `https://github.com/${repository}/commit/${sha}` : null;
}

/** The short SHA, which reads the same in every language; the row it stands in says it is a commit. */
export function commitTitle(ref: string): string {
  return ref.toLowerCase().slice(0, 7);
}

/** A canonical GitHub pull-request link with its readable title, or null for any other value. */
export function githubPullRequestReference(ref: string): { ref: string; url: string; title: string } | null {
  const canonical = [...prLinks([ref])][0];
  if (!canonical) return null;
  const number = /\/pull\/([1-9]\d*)$/.exec(canonical)?.[1];
  return number ? { ref: canonical, url: canonical, title: `PR #${number}` } : null;
}

/**
 * Normalize a pull request URL without asking GitHub. GitHub pull links become their canonical lowercase form;
 * other HTTP(S) URLs are kept whole; anything that is not an HTTP(S) URL keeps its reference text without a link.
 */
export function pullRequestReference(ref: string): { ref: string; url: string | null; title: string } {
  const github = githubPullRequestReference(ref);
  if (github) return github;
  try {
    const url = new URL(ref);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username !== '' || url.password !== '') {
      return { ref: 'PR', url: null, title: 'PR' };
    }
    // Keep no query or fragment: a copied link may carry tokens that do not belong in the history index.
    const clean = `${url.origin}${url.pathname}`;
    const number = /\/pull\/([1-9]\d*)\/?$/.exec(url.pathname)?.[1];
    return { ref: clean, url: clean, title: number ? `PR #${number}` : `PR (${url.hostname})` };
  } catch {
    return { ref, url: null, title: 'PR' };
  }
}
