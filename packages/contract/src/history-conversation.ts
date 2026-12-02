/** Browser-safe: what happened to an agent's conversation, as History and a turn's work say it. */
import { z } from 'zod';
import { NEW_CONVERSATION_REASONS, runCompactionSchema } from './run-contract.js';

/**
 * What happened to an agent's conversation (conversationChanges): started anew — why, when the Run that started it says
 * (its newConversation), with the title of the report that prepared it — or compacted, with its fill before and after.
 */
const newChange = z.object({ change: z.literal('new'), because: z.enum(NEW_CONVERSATION_REASONS).optional(), report: z.string().optional() }).strict();
const compactedChange = runCompactionSchema.omit({ at: true }).extend({ change: z.literal('compacted') }).strict();
export const conversationChangeSchema = z.discriminatedUnion('change', [newChange, compactedChange]);
/** The same, with when it happened (a Task view's list of them). */
const at = z.iso.datetime({ offset: true });
export const datedConversationChangeSchema = z.discriminatedUnion('change', [newChange.extend({ at }), compactedChange.extend({ at })]);
