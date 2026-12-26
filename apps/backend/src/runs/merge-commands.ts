/** The pull request merges a script asks GitHub for, each read from its own command. */

/** `undefined`: the command leaves it out. `null`: only the shell can say what it is. */
type Named = string | null | undefined;
export type MergeAsked = { repository: Named; number: Named };

/** What `gh pr` or `gh api` is given, up to the end of the command; quotes and escapes hold what would end it. */
const GH = /\bgh\s+(pr|api)\b((?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[^\n;|&"'`\\)])*)/g;
const WORD = /(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[^\n]|[^\s"'\\])+/g;
const WITH_VALUE = /^(?:-[RbFtAXHfq]|--(?:repo|body|body-file|subject|author-email|match-head-commit|method|header|field|raw-field|input|jq|template|hostname|cache))$/;
const bare = (word: string) => word.replace(/["'\\]/g, '');

function repositoryNamed(word: string): string | null {
  if (/[$`]/.test(word)) return null;
  return /^(?:https?:\/\/)?(?:github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(word)?.[1]?.toLowerCase() ?? null;
}

/** The words of a command and the values of its options, by option. */
function parsed(text: string): { words: string[]; options: Map<string, string> } {
  const words: string[] = [], options = new Map<string, string>(), all = (text.match(WORD) ?? []).map(bare);
  for (let at = 0; at < all.length; at++) {
    const word = all[at]!, [, option, value] = /^(--[\w-]+)=(.*)$/.exec(word) ?? /^(-[RX])=?(.+)$/.exec(word) ?? [];
    if (option) options.set(option, value!);
    else if (WITH_VALUE.test(word)) options.set(word, all[++at] ?? '');
    else if (!word.startsWith('-')) words.push(word);
  }
  return { words, options };
}

export function mergesAsked(script: string): MergeAsked[] {
  return [...script.matchAll(GH)].flatMap(({ 1: kind, 2: text = '', index }): MergeAsked[] => {
    const { words, options } = parsed(text), before = script.slice(0, index);
    if (kind === 'api') {
      const target = words.map(word => /(?:^|\/)repos\/(.+)\/pulls\/([^/]+)\/merge$/.exec(word)).find(Boolean);
      if (!target || (options.get('-X') ?? options.get('--method'))?.toUpperCase() !== 'PUT') return [];
      return [{ repository: target[1] === '{owner}/{repo}' ? undefined : repositoryNamed(target[1]!), number: /^\d+$/.test(target[2]!) ? target[2] : null }];
    }
    if (words[0] !== 'merge') return [];
    const target = words[1], url = target === undefined ? null : /^https?:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/i.exec(target);
    if (url) return [{ repository: repositoryNamed(url[1]!), number: url[2] }];
    const named = options.get('-R') ?? options.get('--repo')
      ?? (/\bGH_REPO=(\S+)\s[^\n;|&]*$/.exec(before) ?? [...before.matchAll(/\bexport\s+GH_REPO=([^\s;&|]+)/g)].at(-1))?.[1];
    return [{ repository: named === undefined ? undefined : repositoryNamed(bare(named)),
      number: target === undefined ? undefined : /^#?(\d+)$/.exec(target)?.[1] ?? null }];
  });
}
