import { foldSnippet, type Snippet } from '@alpacawork/contract';

/** The mark as a keyboard types it, half or full width. */
export const SNIPPET_TRIGGERS = [';', '；'] as const;
/** What a `;` does not call a snippet after: in code or Latin punctuation it ends a statement or a word. */
export const ENDS_STATEMENT = /[\x21-\x7e]/;
export const snippetLine = (text: string) => text.trim().replace(/\s*\n\s*/g, ' ');

/** The snippets that match, in their order: by the key's start, then anywhere in the key, then by category or text. */
export function findSnippets(list: readonly Snippet[], query: string, category: string | null = null): Snippet[] {
  const typed = foldSnippet(query.trim().replace(/^[;；]/, ''));
  const rank = ({ key, text, category: own }: Snippet) => {
    const name = foldSnippet(key);
    return name.startsWith(typed) ? 0 : name.includes(typed) ? 1 : foldSnippet(`${own ?? ''}\n${text}`).includes(typed) ? 2 : null;
  };
  return list.filter(each => category === null || each.category === category)
    .flatMap(each => { const at = rank(each); return at === null ? [] : [{ each, at }]; })
    .sort((a, b) => a.at - b.at).map(({ each }) => each);
}
/** The categories in use, by name. */
export const categoriesOf = (list: readonly Snippet[]) =>
  [...new Set(list.flatMap(each => each.category ?? []))].sort((a, b) => a.localeCompare(b));
