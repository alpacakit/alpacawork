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
const unseen = (snippet: Snippet) => !!snippet.unseen;
/** The order the lists show: what is new first, the latest added leading, then what is put into the input most; otherwise the latest added first. */
export const inUseOrder = (list: readonly Snippet[], isNew = unseen) => list.map((each, at) => ({ each, at, fresh: isNew(each) }))
  .sort((one, other) => Number(other.fresh) - Number(one.fresh) || (one.fresh ? 0 : (other.each.uses ?? 0) - (one.each.uses ?? 0)) || other.at - one.at)
  .map(({ each }) => each);
/** How long the input's list keeps an added snippet at its top, seen or used meanwhile or not. */
const NEW_FOR_MS = 3 * 24 * 60 * 60 * 1000;
/** The order of the input's list, where new is what was added in the last days, whoever added it, or not seen yet. */
export const inInputOrder = (list: readonly Snippet[], now = Date.now()) =>
  inUseOrder(list, each => unseen(each) || each.addedAt !== undefined && now - Date.parse(each.addedAt) < NEW_FOR_MS);
/**
 * What putting a deleted snippet back writes: its words alone, so it comes back as the person's own. What the lists
 * counted and marked (`uses`, `unseen`, `auto`, `addedAt`) is not something a save writes.
 */
export const restoredSnippet = ({ key, text, category }: Snippet) => ({ key, text, category });
