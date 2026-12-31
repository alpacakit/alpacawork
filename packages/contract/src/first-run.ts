import { z } from 'zod';
import { projectIdSchema } from './fields.js';

/** The project a new workspace starts with: a place to try things in, and where the walkthroughs do. */
export const SAMPLE_PROJECT_NAME = 'Sample Project';

/** The setup screen's steps, in the order they are taken. */
export const setupSteps = ['display', 'agents', 'skills'] as const;
export const setupStepSchema = z.enum(setupSteps);
export type SetupStep = z.infer<typeof setupStepSchema>;

/**
 * A new workspace's setup: the project it opens on, and the step it was left on until it is finished. Finished, it is at
 * no step. A workspace without this file (made before it existed) has nothing to set up.
 */
const firstRun = z.object({ version: z.literal(1), project: projectIdSchema });
export const firstRunSchema = z.union([
  firstRun.extend({ step: setupStepSchema, finishedAt: z.null() }),
  firstRun.extend({ finishedAt: z.iso.datetime() }),
]);
export type FirstRun = z.infer<typeof firstRunSchema>;

export const firstRunChangeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('step'), step: setupStepSchema }).strict(),
  z.object({ kind: z.literal('finish') }).strict(),
]);
export type FirstRunChange = z.infer<typeof firstRunChangeSchema>;
export const firstRunRequestSchema = z.object({ change: firstRunChangeSchema }).strict();
export const firstRunResponseSchema = z.object({ state: firstRunSchema.nullable() }).strict();
export type FirstRunResponse = z.infer<typeof firstRunResponseSchema>;

/** Written once, by the initialization of a new workspace. */
export const initialFirstRun = (project: string): FirstRun =>
  firstRunSchema.parse({ version: 1, project, step: 'display', finishedAt: null });

/** Setup stays finished; until then the step is where the person last was. */
export function applyFirstRun(state: FirstRun, change: FirstRunChange, now: string): FirstRun {
  if (state.finishedAt !== null) return state;
  return change.kind === 'finish' ? { version: state.version, project: state.project, finishedAt: now } : { ...state, step: change.step };
}
