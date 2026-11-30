import { foldSnippet, withoutMark, type Snippet } from '@alpacawork/contract';

/** What a `;` does not call a snippet after: in code or Latin punctuation it ends a statement or a word. */
export const ENDS_STATEMENT = /[\x21-\x7e]/;
export const snippetLine = (text: string) => text.trim().replace(/\s*\n\s*/g, ' ');
/** What a snippet is called by: its key, or its text when it has none. */
const calledBy = ({ key, text }: Snippet) => foldSnippet(key ?? snippetLine(text));
/** What is typed is the start of what calls the snippet, so the snippet is what is meant: words it only holds are not. */
export const callsSnippet = (snippet: Snippet, typed: string) => calledBy(snippet).startsWith(foldSnippet(typed));

/** The snippets that what is typed after the mark calls, in their order: by the start of the key or text it is called by, then by words it holds. */
export function findSnippets(list: readonly Snippet[], typed: string, category: string | null = null): Snippet[] {
  const query = foldSnippet(typed);
  const own = list.filter(each => category === null || each.category === category);
  const called = own.filter(each => callsSnippet(each, query));
  // Words past a space are a sentence going on, unless a snippet's own start runs that far.
  const held = /\s/.test(query) ? [] : own.filter(each => !called.includes(each) && holds(each, query));
  return [...called, ...held.filter(each => calledBy(each).includes(query)), ...held.filter(each => !calledBy(each).includes(query))];
}
const holds = ({ key, text, category }: Snippet, query: string) => foldSnippet([key, category, snippetLine(text)].join('\n')).includes(query);
/** The snippets that hold the words searched for. */
export const searchSnippets = (list: readonly Snippet[], words: string) =>
  list.filter(each => holds(each, foldSnippet(withoutMark(words.trim()))));
/** The categories in use, by name. */
export const categoriesOf = (list: readonly Snippet[]) =>
  [...new Set(list.flatMap(each => each.category ?? []))].sort((a, b) => a.localeCompare(b));
