import { z } from 'zod';

/** The mark that calls a snippet in the input, before its key; a Japanese keyboard types it full width. */
export const SNIPPET_MARK = ';';
export const SNIPPET_MARKS = [SNIPPET_MARK, '；'] as const;
/** A key as someone may write it, with the mark in front. */
export const withoutMark = (key: string) => key.replace(new RegExp(`^[${SNIPPET_MARKS.join('')}]+`), '');
export const SNIPPET_LIMITS = { key: 40, text: 8000, category: 40 } as const;
/** Width and letter case do not tell two keys, or two categories, apart. */
export const foldSnippet = (text: string) => text.normalize('NFKC').toLowerCase();
export const snippetLine = (text: string) => text.trim().replace(/\s*\n\s*/g, ' ');
export const snippetSearchQuery = (words: string) => foldSnippet(withoutMark(words.trim()));

/** A part of a text left to fill in each time, by its name: `{{name}}`, full width too. One line, and short: what is longer is not a name. */
export const SNIPPET_PLACEHOLDER = '{{name}}';
const PLACEHOLDER = /(?:\{\{|｛｛)[^{}｛｝\r\n]{1,40}(?:\}\}|｝｝)/gu;
export const snippetPlaceholders = (text: string) => [...text.matchAll(PLACEHOLDER)].map(({ 0: { length }, index }) => ({ index, length }));

/** A key as it is typed after the mark: one word. The mark itself is not part of it. A snippet without one is called by the start of its text. */
export const snippetKeySchema = z.string().min(1).max(SNIPPET_LIMITS.key)
  .regex(/^\S+$/u, 'A key has no spaces')
  .regex(new RegExp(`^[^${SNIPPET_MARKS.join('')}]*$`), 'A key has no ;');
/** Written the same whoever saves it: a file's last line break or CRLF is not part of the text. */
export const snippetTextSchema = z.string().transform(text => text.replace(/\r\n?/g, '\n').trim())
  .pipe(z.string().min(1, 'A snippet needs text').max(SNIPPET_LIMITS.text));
export const snippetCategorySchema = z.string().trim().min(1).max(SNIPPET_LIMITS.category)
  .regex(/^[^\r\n]*$/, 'A category is one line');
/** `id` is what a change names, so a key can be left out, added or changed like any other part. */
export const snippetIdSchema = z.string().min(1).max(64);
/**
 * `uses`: how many times the person has put it into the input, left out until the first. `unseen`: an AI added it and no
 * list has shown it to the person yet. `auto`: an AI added it on its own judgment, not because the person's words asked
 * for it; it stays whatever happens to the snippet later. `addedAt`: when it was added, whoever added it; one without it
 * was added before this was kept.
 */
export const snippetSchema = z.object({ id: snippetIdSchema, key: snippetKeySchema.nullable(), text: snippetTextSchema, category: snippetCategorySchema.nullable(),
  uses: z.number().int().positive().optional(), unseen: z.literal(true).optional(), auto: z.literal(true).optional(),
  addedAt: z.iso.datetime({ offset: true }).optional() }).strict();
export type Snippet = z.infer<typeof snippetSchema>;

/** Match a folded query and locate it in the folded text, or start at the beginning for a match in the key or category. */
export function matchSnippet({ key, text, category }: Snippet, query: string) {
  const line = snippetLine(text);
  const folded = foldSnippet(line);
  const index = folded.indexOf(query);
  if (index < 0 && !foldSnippet([key, category, ''].join('\n')).concat(folded).includes(query)) return null;
  return { line, index: Math.max(index, 0) };
}

export function searchSnippets(list: readonly Snippet[], words: string): Snippet[] {
  const query = snippetSearchQuery(words);
  return list.filter(each => matchSnippet(each, query) !== null);
}

const unique = (values: readonly string[]) => new Set(values).size === values.length;
/** In the order they were added. No two IDs are the same, nor two keys (`foldSnippet`). */
export const snippetListSchema = z.array(snippetSchema).superRefine((list, context) => {
  if (!unique(list.map(each => each.id)) || !unique(list.flatMap(each => each.key === null ? [] : foldSnippet(each.key))))
    context.addIssue({ code: 'custom', message: 'Duplicate snippet ID or key' });
});
export const snippetsResponseSchema = z.object({ snippets: snippetListSchema, revision: z.string().min(1) }).strict();
export type SnippetsResponse = z.infer<typeof snippetsResponseSchema>;
const snippetListRowSchema = snippetSchema.omit({ text: true }).extend({ excerpt: z.string() });
export const snippetListResponseSchema = snippetsResponseSchema.extend({ snippets: z.array(snippetListRowSchema) });

const expectedRevision = z.string().min(1);
export const snippetListInput = z.object({ text: z.string().optional() }).strict();
export const snippetGetInput = z.object({ snippet: snippetIdSchema.optional() }).strict();
/**
 * With an ID, what is left out keeps its value; without one it is a new snippet, which needs its text. `source:
 * 'instruction'` says the person's words asked for the new snippet, so it is not marked as an AI's own (`auto`).
 */
export const snippetSetInput = z.object({ snippet: snippetIdSchema.optional(), key: snippetKeySchema.nullable().optional(), text: snippetTextSchema.optional(),
  category: snippetCategorySchema.nullable().optional(), source: z.enum(['instruction']).optional(), expectedRevision }).strict()
  .refine(value => value.snippet === undefined || value.source === undefined, 'Use --source only when adding a snippet');
export const snippetDeleteInput = z.object({ snippet: snippetIdSchema, expectedRevision }).strict();
export type SnippetChange = Omit<z.infer<typeof snippetSetInput>, 'expectedRevision' | 'source'>;
export type SnippetProblem = { kind: 'snippet_key_taken'; key: string } | { kind: 'snippet_not_found' } | { kind: 'snippet_text_required' };

/**
 * The list with one snippet added (as `added`: its ID, when, whether the person has yet to see it, and whether an AI
 * added it on its own judgment) or changed, or why it cannot be.
 */
export function setSnippet(list: readonly Snippet[], { snippet: id, ...change }: SnippetChange, added: { id: string; addedAt: string; unseen: boolean; auto: boolean }): Snippet[] | SnippetProblem {
  const held = id === undefined ? undefined : list.find(each => each.id === id);
  if (id !== undefined && !held) return { kind: 'snippet_not_found' };
  const text = change.text ?? held?.text;
  if (text === undefined) return { kind: 'snippet_text_required' };
  const others = list.filter(each => each !== held);
  const key = change.key === undefined ? held?.key ?? null : change.key;
  const taken = key !== null && others.find(each => each.key !== null && foldSnippet(each.key) === foldSnippet(key));
  if (taken) return { kind: 'snippet_key_taken', key: taken.key! };
  const named = change.category === undefined ? held?.category ?? null : change.category;
  // A category in use is joined, not repeated in other letters.
  const category = named && (others.find(each => each.category !== null && foldSnippet(each.category) === foldSnippet(named))?.category ?? named);
  const next: Snippet = held ? { ...held, key, text, category } : { id: added.id, key, text, category, addedAt: added.addedAt, ...added.unseen ? { unseen: true } : {}, ...added.auto ? { auto: true } : {} };
  return held ? list.map(each => each === held ? next : each) : [...list, next];
}
/** What the person's lists saw: the snippet put into the input (`used`), and those shown (`seen`). IDs no longer held are passed over. */
export const snippetMarkInput = z.object({ used: snippetIdSchema.optional(), seen: z.array(snippetIdSchema).max(1000).optional() }).strict();
export type SnippetMark = z.infer<typeof snippetMarkInput>;
export function markSnippets(list: readonly Snippet[], { used, seen = [] }: SnippetMark): Snippet[] {
  return list.map(({ unseen, ...each }) => ({ ...each, ...each.id === used ? { uses: (each.uses ?? 0) + 1 } : {},
    ...unseen && !seen.includes(each.id) ? { unseen } : {} }));
}
export function deleteSnippet(list: readonly Snippet[], id: string): Snippet[] | SnippetProblem {
  const left = list.filter(each => each.id !== id);
  return left.length === list.length ? { kind: 'snippet_not_found' } : left;
}
