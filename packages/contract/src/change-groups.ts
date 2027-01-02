import { z } from 'zod';

/** alpacawork's own records a group can show. A skill or an instruction file is found where agents read it. */
export const changeGroupRecordSchema = z.enum(['policy', 'check', 'automation', 'model-rule', 'skill', 'instructions']);
/**
 * The instruction files an agent reads at every start, which the record `instructions` is about: they steer it as skills
 * do. The person's own are relative to HOME, and no commit holds them; a project's are relative to its code location.
 */
export const PERSONAL_INSTRUCTIONS = ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.gemini/GEMINI.md', '.gemini/AGENTS.md', '.grok/AGENTS.md',
  '.copilot/copilot-instructions.md', '.pi/agent/AGENTS.md', '.config/opencode/AGENTS.md', '.agents/AGENTS.md'] as const;
export const PROJECT_INSTRUCTIONS = ['CLAUDE.md', 'CLAUDE.local.md', '.claude/CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '.github/copilot-instructions.md'] as const;
export type ChangeGroupRecord = z.infer<typeof changeGroupRecordSchema>;
export const CHANGE_GROUP_NAME_LIMIT = 40;
export const CHANGE_GROUP_PATHS_LIMIT = 50;

export const changeGroupPathSchema = z.string().trim().min(1).max(1000).refine(path => /^(?:\/|~\/|[A-Za-z]:[\\/])/.test(path) && !path.includes('\0'),
  'Enter a full path, or one that starts with ~/');

/** A change to a group: what is left out stays. The built-in group keeps its name. */
export const changeGroupInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(CHANGE_GROUP_NAME_LIMIT).optional(),
  records: z.array(changeGroupRecordSchema).max(20).transform(records => [...new Set(records)]).optional(),
  paths: z.array(changeGroupPathSchema).max(CHANGE_GROUP_PATHS_LIMIT).transform(paths => [...new Set(paths)]).optional(),
  widget: z.boolean().optional(),
});
export type ChangeGroupInput = z.input<typeof changeGroupInputSchema>;

export const changeGroupSchema = z.object({
  id: z.number().int().positive(),
  /** null: the built-in group, which the screen names. */
  name: z.string().nullable(),
  records: z.array(changeGroupRecordSchema),
  paths: z.array(z.object({
    path: z.string(),
    /** git: in a repository, where earlier commits can be read too; files: outside one; missing: not there now. */
    state: z.enum(['git', 'files', 'missing']),
    /** More folders than are watched: a change in the rest shows later. */
    large: z.boolean(),
  })),
  widget: z.boolean(),
});
export type ChangeGroup = z.infer<typeof changeGroupSchema>;

export const changeGroupsSchema = z.object({ groups: z.array(changeGroupSchema) });

/** The event of /api/events that says the change history has something new. */
export const CHANGES_EVENT = 'changes';
/** What it says changed: the entries, and so whatever is read from them; only which of them are read; what is kept of the groups; or the rules for what is left out. */
export type ChangesEventData = 'entries' | 'read' | 'groups' | 'exclusions';
