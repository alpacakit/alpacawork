/**
 * The settings a project can decide for itself, and the one rule that resolves them: the nearest explicit value wins,
 * from the project through its parent projects to the workspace, then the product default. The table
 * `scoped_settings` has one typed column per definition; the screen, the commands, the store and the migration read
 * this table of definitions.
 */
import { z } from 'zod';
import { taskIdSchema } from './fields.js';
import { changeReasonInputSchema } from './change-reason.js';
import { personalSettingsResponseSchema } from './personal-settings.js';

const projectId = taskIdSchema.regex(/^P/, 'Use a project ID');
const flag = z.boolean();
/** Who may read a value: every caller the entry lets in, or only whoever speaks for the user. */
type Readers = 'everyone' | 'user';
/** Who may change a value: whoever speaks for the user, or only a person. */
type Writers = 'user' | 'person';
type Definition<Key extends string, Value extends z.ZodType> = {
  key: Key;
  /** The column of `scoped_settings` that holds the explicit value; NULL there means "decided further up". */
  column: string;
  value: Value;
  defaultValue: z.infer<Value>;
  readers: Readers;
  writers: Writers;
  /** Whether a change is kept in the change history, with its optional reason. */
  history: boolean;
};
const define = <const Key extends string, Value extends z.ZodType>(definition: Definition<Key, Value>) => definition;

export const scopedEditApprovalSchema = z.enum(['manual', 'auto']);
export const scopedSettings = [
  define({ key: 'automations.edit_approval', column: 'automation_edit_approval', value: scopedEditApprovalSchema,
    defaultValue: 'manual', readers: 'everyone', writers: 'person', history: true }),
  define({ key: 'push.review', column: 'push_review', value: flag, defaultValue: true, readers: 'user', writers: 'user', history: false }),
  define({ key: 'push.question', column: 'push_question', value: flag, defaultValue: true, readers: 'user', writers: 'user', history: false }),
  define({ key: 'push.followup', column: 'push_followup', value: flag, defaultValue: true, readers: 'user', writers: 'user', history: false }),
  define({ key: 'push.done', column: 'push_done', value: flag, defaultValue: false, readers: 'user', writers: 'user', history: false }),
  define({ key: 'push.stopped', column: 'push_stopped', value: flag, defaultValue: true, readers: 'user', writers: 'user', history: false }),
  /** Minutes one Run of a Task may take; 0 sets no limit. Coordinator and automation Runs have their own limits. */
  define({ key: 'limits.run_minutes', column: 'run_minutes', value: z.number().finite().min(0),
    defaultValue: 0, readers: 'everyone', writers: 'user', history: false }),
  /** Automatic requests one placement takes on one Task; 0 stops them. */
  define({ key: 'limits.automatic_per_placement', column: 'automatic_per_placement',
    value: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), defaultValue: 20, readers: 'everyone', writers: 'user', history: false }),
] as const;

export type ScopedSettingDefinition = typeof scopedSettings[number];
export type ScopedSettingKey = ScopedSettingDefinition['key'];
export type ScopedSettingValue = boolean | number | z.infer<typeof scopedEditApprovalSchema>;
export type ScopedSettingValues = { [Definition in ScopedSettingDefinition as Definition['key']]: z.infer<Definition['value']> };
export const SCOPED_SETTING_KEYS = scopedSettings.map(definition => definition.key) as [ScopedSettingKey, ...ScopedSettingKey[]];
/** What the person is notified of: the settings a Task notice is decided by. */
export const SCOPED_PUSH_KEYS = ['push.review', 'push.question', 'push.followup', 'push.done', 'push.stopped'] as const satisfies readonly ScopedSettingKey[];
export const scopedSetting = <Key extends ScopedSettingKey>(key: Key) =>
  scopedSettings.find(definition => definition.key === key) as Extract<ScopedSettingDefinition, { key: Key }>;
export const isScopedSettingKey = (key: string): key is ScopedSettingKey => scopedSettings.some(definition => definition.key === key);
export const scopedSettingDefaults = Object.fromEntries(scopedSettings.map(definition =>
  [definition.key, definition.defaultValue])) as ScopedSettingValues;

export const scopedSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('global').describe('The workspace-wide value, or the product default when the workspace sets none.') }),
  z.strictObject({ kind: z.literal('project'), project: projectId.describe('Project whose explicit value applies.') }),
]).describe('Scope that decides a value.');
export type ScopedSource = z.infer<typeof scopedSourceSchema>;
const resolved = <Value extends z.ZodType>(value: Value) => z.strictObject({
  setting: value.nullable().describe('Explicit value at this scope, or null when this scope decides nothing.'),
  effective: value.describe('Value in effect at this scope.'),
  source: scopedSourceSchema,
  inherited: z.strictObject({ value, source: scopedSourceSchema }).nullable()
    .describe('Value that applies when this scope decides nothing; null for the workspace-wide scope.'),
});
export type ResolvedScopedSetting<Value = ScopedSettingValue> = {
  setting: Value | null; effective: Value; source: ScopedSource; inherited: { value: Value; source: ScopedSource } | null;
};
export type ResolvedScopedSettings = { [Key in ScopedSettingKey]: ResolvedScopedSetting<ScopedSettingValues[Key]> };
type ResolvedSchema<Value> = Value extends z.ZodType ? z.ZodOptional<ReturnType<typeof resolved<Value>>> : never;
const settingsShape = Object.fromEntries(scopedSettings.map(definition =>
  [definition.key, resolved(definition.value).optional()])) as unknown as {
    [Definition in ScopedSettingDefinition as Definition['key']]: ResolvedSchema<Definition['value']> };
/** Each save of a scope's row advances its revision by one; 0 names a scope that has no row yet. */
export const scopedRevisionSchema = z.number().int().nonnegative();
export const scopedSettingsResultSchema = z.strictObject({
  project: projectId.nullable().describe('Project whose settings these are, or null for the workspace-wide settings.'),
  revision: scopedRevisionSchema.describe('Revision of this scope\'s saved settings; pass it back when saving.'),
  settings: z.strictObject(settingsShape).describe('The settings the caller may read.'),
}).describe('Settings a project can decide for itself, as one scope resolves them.');
export type ScopedSettingsResult = z.infer<typeof scopedSettingsResultSchema>;

export const scopedSettingsGetInput = z.strictObject({ project: projectId.optional() });
const valuesShape = Object.fromEntries(scopedSettings.map(definition =>
  [definition.key, definition.value.nullable().optional()])) as unknown as {
    [Definition in ScopedSettingDefinition as Definition['key']]: z.ZodOptional<z.ZodNullable<Definition['value']>> };
/** The settings one save changes; null hands the decision back to the scope above. */
export const scopedSettingChangesSchema = z.strictObject(valuesShape)
  .refine(values => Object.values(values).some(value => value !== undefined), 'Name at least one setting to change');
export type ScopedSettingChanges = z.infer<typeof scopedSettingChangesSchema>;
export const scopedSettingsSetInput = z.strictObject({
  project: projectId.optional(), expectedRevision: scopedRevisionSchema, values: scopedSettingChangesSchema,
  reason: changeReasonInputSchema,
});

/**
 * A value as the command line writes it: `true`/`false` for a flag, a number for a limit, `null` for "decided further
 * up". The screen sends JSON and is read the same way.
 */
export function readScopedSettingValue(key: ScopedSettingKey, value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (value === 'null') return null;
  const definition = scopedSetting(key);
  if (definition.value === flag) return value === 'true' ? true : value === 'false' ? false : value;
  if (definition.value instanceof z.ZodNumber && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return value;
}

/** Automatic requests a placement takes, as every seat reads it: the workspace's value and each project's explicit one. */
export type AutomaticLimits = { readonly global: number; readonly projects: Readonly<Record<string, number>> };
/**
 * The inheritance rule, in one place: going up from the nearest scope, the first one that decides wins. Null when none
 * of them decides, which leaves the workspace's value.
 */
export function nearestDecision<Scope, Value>(scopes: readonly Scope[],
  decisionOf: (scope: Scope) => Value | null | undefined): { scope: Scope; value: Value } | null {
  for (const scope of scopes) {
    const value = decisionOf(scope);
    if (value !== null && value !== undefined) return { scope, value };
  }
  return null;
}
/** The limit for a Task from the Tasks above it, nearest first (its own ID first when it is a project). */
export const automaticLimitFor = (limits: AutomaticLimits, ancestry: readonly string[]): number =>
  nearestDecision(ancestry, id => limits.projects[id])?.value ?? limits.global;

/**
 * What `settings get` and `settings set` answer: the person's own settings with their revision for whoever speaks for
 * the user, and the scope's settings under `scoped` with their own revision. The two revisions are unrelated.
 */
export const settingsResultSchema = personalSettingsResponseSchema.partial().extend({ scoped: scopedSettingsResultSchema.optional() });
