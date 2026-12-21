import { z } from 'zod';

const changeReasonText = z.string().trim().max(1000);
export const changeReasonSchema = changeReasonText.min(1);
export const changeReasonInputSchema = changeReasonText.optional();

export const historyReasonSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('recorded'), source: z.enum(['user', 'system']), text: z.string() }),
  z.object({ status: z.literal('missing') }),
  z.object({ status: z.literal('restricted') }),
]);
