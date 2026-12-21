import { z } from 'zod';

export const changeReasonSchema = z.string().trim().min(1).max(1000);

export const historyReasonSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('recorded'), source: z.enum(['user', 'system']), text: z.string() }),
  z.object({ status: z.literal('missing') }),
  z.object({ status: z.literal('restricted') }),
]);
