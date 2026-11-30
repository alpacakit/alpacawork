import { z } from 'zod';

/** The mark that calls a snippet in the input, before its key; a Japanese keyboard types it full width. */
export const SNIPPET_MARK = ';';
export const SNIPPET_MARKS = [SNIPPET_MARK, '；'] as const;
/** A key as someone may write it, with the mark in front. */
export const withoutMark = (key: string) => key.replace(new RegExp(`^[${SNIPPET_MARKS.join('')}]+`), '');
export const SNIPPET_LIMITS = { key: 40, text: 8000, category: 40 } as const;
/** Whether two keys name the same snippet: width and letter case do not tell keys apart. */
export const foldSnippet = (text: string) => text.normalize('NFKC').toLowerCase();

/** A key as it is typed after the mark: one word. The mark itself is not part of it. */
export const snippetKeySchema = z.string().min(1).max(SNIPPET_LIMITS.key)
  .regex(/^\S+$/u, 'A key has no spaces')
  .refine(key => withoutMark(key) === key, 'A key does not start with ;');
/** Written the same whoever saves it: a file's last line break or CRLF is not part of the text. */
export const snippetTextSchema = z.string().transform(text => text.replace(/\r\n?/g, '\n').trim())
  .pipe(z.string().min(1, 'A snippet needs text').max(SNIPPET_LIMITS.text));
export const snippetCategorySchema = z.string().trim().min(1).max(SNIPPET_LIMITS.category)
  .regex(/^[^\r\n]*$/, 'A category is one line');
export const snippetSchema = z.object({ key: snippetKeySchema, text: snippetTextSchema, category: snippetCategorySchema.nullable() }).strict();
export type Snippet = z.infer<typeof snippetSchema>;
/** In the order they were added. No two keys are the same (`foldSnippet`). */
export const snippetListSchema = z.array(snippetSchema).superRefine((list, context) => {
  if (new Set(list.map(each => foldSnippet(each.key))).size !== list.length)
    context.addIssue({ code: 'custom', message: 'Duplicate snippet key' });
});
export const snippetsResponseSchema = z.object({ snippets: snippetListSchema, revision: z.string().min(1) }).strict();
export type SnippetsResponse = z.infer<typeof snippetsResponseSchema>;

const expectedRevision = z.string().min(1);
/** A key left out of a change keeps its value; a new snippet needs its text. */
export const snippetSetInput = z.object({ key: snippetKeySchema, text: snippetTextSchema.optional(),
  category: snippetCategorySchema.nullable().optional(), newKey: snippetKeySchema.optional(), create: z.boolean().optional(), expectedRevision });
export const snippetDeleteInput = z.object({ key: snippetKeySchema, expectedRevision });
export type SnippetChange = Omit<z.infer<typeof snippetSetInput>, 'expectedRevision'>;
export type SnippetProblem = 'snippet_key_taken' | 'snippet_not_found' | 'snippet_text_required';

const at = (list: readonly Snippet[], key: string) => list.findIndex(each => foldSnippet(each.key) === foldSnippet(key));
/** The list with one snippet added or changed, or why it cannot be. */
export function setSnippet(list: readonly Snippet[], change: SnippetChange): Snippet[] | { problem: SnippetProblem; key: string } {
  const index = at(list, change.key), held = list[index];
  if (held && change.create) return { problem: 'snippet_key_taken', key: held.key };
  if (!held && change.newKey !== undefined) return { problem: 'snippet_not_found', key: change.key };
  const text = change.text ?? held?.text;
  if (text === undefined) return { problem: 'snippet_text_required', key: change.key };
  // A category in use is joined, not repeated in other letters.
  const category = change.category && (list.find((each, i) => i !== index && each.category !== null && foldSnippet(each.category) === foldSnippet(change.category!))?.category ?? change.category);
  const next: Snippet = { key: change.newKey ?? held?.key ?? change.key, text,
    category: category === undefined ? held?.category ?? null : category };
  const taken = at(list, next.key);
  if (taken >= 0 && taken !== index) return { problem: 'snippet_key_taken', key: list[taken]!.key };
  return held ? list.map((each, i) => i === index ? next : each) : [...list, next];
}
export function deleteSnippet(list: readonly Snippet[], key: string): Snippet[] | { problem: SnippetProblem; key: string } {
  const index = at(list, key);
  return index < 0 ? { problem: 'snippet_not_found', key } : list.filter((_, i) => i !== index);
}
