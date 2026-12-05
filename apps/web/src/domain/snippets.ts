import { foldSnippet, matchSnippet, snippetLine, type Snippet } from '@alpacawork/contract';

/** What a `;` does not call a snippet after: in code or Latin punctuation it ends a statement or a word. */
export const ENDS_STATEMENT = /[\x21-\x7e]/;
/** What a snippet is called by: its key, or its text when it has none. */
const calledBy = ({ key, text }: Snippet) => foldSnippet(key ?? snippetLine(text));
/** What is typed is the start of what calls the snippet, so the snippet is what is meant: words it only holds are not. */
export const callsSnippet = (snippet: Snippet, typed: string) => calledBy(snippet).startsWith(foldSnippet(typed));

/** The snippets that what is typed after the mark calls, in their order: by the start of what calls each, then, unless only starts are asked for, by words it holds. */
export function findSnippets(list: readonly Snippet[], typed: string, startsOnly = false): Snippet[] {
  const query = foldSnippet(typed);
  const called = list.filter(each => callsSnippet(each, query));
  // Words past a space are a sentence going on, unless a snippet's own start runs that far.
  const held = startsOnly ? [] : list.filter(each => !called.includes(each) &&
    (/\s/.test(query) ? foldSnippet(snippetLine(each.text)).startsWith(query) : matchSnippet(each, query) !== null));
  return [...called, ...held.filter(each => calledBy(each).includes(query)), ...held.filter(each => !calledBy(each).includes(query))];
}
/** The categories in use, by name. */
export const categoriesOf = (list: readonly Snippet[]) =>
  [...new Set(list.flatMap(each => each.category ?? []))].sort((a, b) => a.localeCompare(b));
/** The order the lists show: what is new first, then what is put into the input most; otherwise the latest added first. */
export const inUseOrder = (list: readonly Snippet[]) => list.map((each, at) => ({ each, at }))
  .sort((one, other) => Number(!!other.each.unseen) - Number(!!one.each.unseen) || (other.each.uses ?? 0) - (one.each.uses ?? 0) || other.at - one.at)
  .map(({ each }) => each);
/**
 * What putting a deleted snippet back writes: its words alone, so it comes back as the person's own. What the lists
 * counted and marked (`uses`, `unseen`, `auto`) is not something a save writes.
 */
export const restoredSnippet = ({ key, text, category }: Snippet) => ({ key, text, category });
