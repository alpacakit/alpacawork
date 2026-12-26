/**
 * What the change history leaves out: rules written as in a .gitignore, one list for every view of it. The changes stay
 * recorded, so what a rule hid shows again once the rule is gone.
 */
import { z } from 'zod';

export const CHANGE_EXCLUSIONS_LIMIT = 20_000;

/** A space at a line's end can be part of a name, so only the lines' ends are made alike. */
const rules = z.string().refine(text => !text.includes('\0'), 'Rules are text')
  .transform(text => text.replace(/\r\n?/g, '\n').replace(/\n+$/, '')).pipe(z.string().max(CHANGE_EXCLUSIONS_LIMIT));
const revision = z.number().int().positive();

export const changeExclusionsSchema = z.strictObject({
  revision: revision.describe('Revision of the rules; pass the latest one back when saving.'),
  rules: z.string().describe('The rules as written, one per line; empty when nothing is left out.'),
});
export type ChangeExclusions = z.infer<typeof changeExclusionsSchema>;

export const changeExclusionsGetInput = z.strictObject({});
export const changeExclusionsSetInput = z.strictObject({ rules, expectedRevision: revision });
export const changeExclusionsAddInput = z.strictObject({
  rule: z.string().max(2000).refine(rule => rule.trim() !== '' && !/[\r\n\0]/.test(rule), 'Give one rule on one line'),
});

/** The rule that leaves out exactly this file, or this folder with all in it. */
export const exclusionRule = (path: string, holds: 'file' | 'folder') =>
  path.replace(/[\\*?[\]]/g, '\\$&').replace(/ +$/, spaces => '\\ '.repeat(spaces.length)) + (holds === 'folder' ? '/' : '');
