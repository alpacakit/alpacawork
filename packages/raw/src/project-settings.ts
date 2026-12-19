/** Project settings shared by storage, API and browser contracts. */
import { z } from 'zod';

const COLOR_FORM = 'color must be six lowercase hex digits: #rrggbb (^#[0-9a-f]{6}$)';
export const MAX_PROJECT_ALIAS_LENGTH = 12;
const ALIAS_FORM = `alias must be 1 to ${MAX_PROJECT_ALIAS_LENGTH} characters`;
export const projectColorSchema = z.string({ error: COLOR_FORM }).regex(/^#[0-9a-f]{6}$/, COLOR_FORM);
export const projectAliasSchema = z.string({ error: ALIAS_FORM }).trim().min(1, ALIAS_FORM).max(MAX_PROJECT_ALIAS_LENGTH, ALIAS_FORM);
/** A project's own settings: its color and optional short alias for narrow headers. Its fields are its schema (task_values store), not settings. */
export const projectSettingsSchema = z.object({ color: projectColorSchema, alias: projectAliasSchema.optional() }).strict();
export type ProjectSettings = z.infer<typeof projectSettingsSchema>;
