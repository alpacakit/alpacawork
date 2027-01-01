/** Browser-safe contract of what the server asks once the desktop app that installed it is gone from this PC. */
import { z } from 'zod';

/** What kept the server from going: agents still working, an update, or a failure its log tells. */
export const uninstallBlockedSchema = z.enum(['agents', 'updating', 'failed']);
export type UninstallBlocked = z.infer<typeof uninstallBlockedSchema>;
/** `none` is also the answer to another device: only a person at this PC is asked. */
export const desktopRemovedSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('none') }).strict(),
  z.object({ state: z.literal('asking'), dataFolder: z.string(), blocked: uninstallBlockedSchema.nullable() }).strict(),
  z.object({ state: z.literal('removing') }).strict(),
]);
export type DesktopRemoved = z.infer<typeof desktopRemovedSchema>;
export const desktopRemovedAnswerSchema = z.discriminatedUnion('answer', [
  z.object({ answer: z.literal('keep') }).strict(),
  z.object({ answer: z.literal('remove'), deleteData: z.boolean(), stopAgents: z.boolean() }).strict(),
]);
export type DesktopRemovedAnswer = z.infer<typeof desktopRemovedAnswerSchema>;
