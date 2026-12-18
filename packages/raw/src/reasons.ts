import { z } from 'zod';

export const TAKEN = ['adopted', 'fix', 'redo', 'dropped'] as const;
export const REQUEST_DECISIONS = [...TAKEN, 'continue'] as const;
export const ANSWER_DECISIONS = [...TAKEN, 'later'] as const;
export const DECISION_CODES = [...REQUEST_DECISIONS, 'later'] as const;
export const settlesResult = (code: typeof DECISION_CODES[number]) =>
  (TAKEN as readonly typeof DECISION_CODES[number][]).includes(code);
export const CAUSES = ['unclear_request', 'misread', 'shortfall', 'premise_changed', 'external', 'other'] as const;
export const ASPECTS = ['look_feel', 'behavior', 'wording', 'speed', 'scope', 'presentation'] as const;
export const PLACED_AS = ['default', 'policy', 'lighter', 'exception'] as const;
export const TRIGGERS = ['instruction', 'found', 'misjudged', 'refine'] as const;
export const REASON_MEANINGS = {
  taken: {
    adopted: 'Used the result as delivered.',
    fix: 'Kept the result and corrected part of it.',
    redo: 'Replaced the result by doing the work again.',
    dropped: 'Set the result aside without using it.',
  } satisfies Record<typeof TAKEN[number], string>,
  cause: {
    unclear_request: 'The request did not make the intended result clear.',
    misread: 'The request was clear but read differently.',
    shortfall: 'The request was understood but the result fell short.',
    premise_changed: 'A requirement or assumption changed after the request.',
    external: 'An outside system or event affected the result.',
    other: 'None of these applies. Describe what went wrong in one line with --note.',
  } satisfies Record<typeof CAUSES[number], string>,
  aspects: {
    look_feel: 'Appearance or ease of use.',
    behavior: 'What the result does.',
    wording: 'The words used.',
    speed: 'How long the work or operation takes.',
    scope: 'What is included.',
    presentation: 'How the result is organized or presented for review.',
  } satisfies Record<typeof ASPECTS[number], string>,
  placedAs: {
    default: 'No model or effort is given with --ai-stack or --selected, because neither the user\'s words nor the project ' +
      'policy names one for this work.',
    policy: 'The AI named is what the user\'s words or the project policy name for this work.',
    lighter: 'A lighter model or lower effort is being tried.',
    exception: 'This choice departs from policy. Give one line with --placed-note.',
  } satisfies Record<typeof PLACED_AS[number], string>,
  trigger: {
    instruction: 'A user or requester directed the change.',
    found: 'Investigation found something that changed the direction.',
    misjudged: 'A failure or an estimate miss led to the change.',
    refine: 'The wording was clarified and the direction stayed the same.',
  } satisfies Record<typeof TRIGGERS[number], string>,
} as const;

export const needsCause = (taken: string | undefined) => taken === 'fix' || taken === 'redo' || taken === 'dropped';

export const causeNoteProblem = (cause: string | null | undefined, note: string | undefined) =>
  cause === 'other' && note === undefined ? '--note is required with --cause other'
    : cause == null && note !== undefined ? '--note needs --cause' : undefined;

export const reasonNoteSchema = z.string().trim().min(1).max(200).regex(/^[^\r\n\u0085\u2028\u2029]+$/u);
export const PLACEMENT_RULE_MAX = 80;
export const placementRuleSchema = z.string().trim().min(1).max(PLACEMENT_RULE_MAX).regex(/^[^\r\n\u0085\u2028\u2029]+$/u);
export const placementRuleProblem = (code: string | undefined, rule: string | undefined) =>
  rule === undefined && (code === 'policy' || code === 'lighter') ? '--placed-rule is required with --placed-as policy or lighter'
    : rule !== undefined && code === undefined ? '--placed-rule needs --placed-as' : undefined;

export const aspectsSchema = z.array(z.enum(ASPECTS)).max(ASPECTS.length)
  .refine(aspects => new Set(aspects).size === aspects.length, 'Name each aspect once');
const id = z.string().min(1).max(128);
export const takenReasonSchema = z.strictObject({ code: z.enum(DECISION_CODES), cause: z.enum(CAUSES).nullable(), aspects: aspectsSchema,
  note: reasonNoteSchema.optional() })
  .refine(taken => needsCause(taken.code) === (taken.cause !== null), 'Only fix, redo and dropped take a cause')
  .refine(taken => needsCause(taken.code) || !taken.aspects.length, 'Only fix, redo and dropped take aspects')
  .superRefine(({ cause, note }, ctx) => {
    const message = causeNoteProblem(cause, note);
    if (message) ctx.addIssue({ code: 'custom', path: ['note'], message });
  });
export const placedReasonSchema = z.strictObject({ code: z.enum(PLACED_AS), note: reasonNoteSchema.optional(), rule: placementRuleSchema.optional() })
  .refine(placed => (placed.code === 'exception') === (placed.note !== undefined), 'Only a placement exception needs a note');
export const triggerReasonSchema = z.strictObject({ code: z.enum(TRIGGERS), fields: z.array(z.string()).min(1), note: reasonNoteSchema.optional() });

export const requestActionReasonSchema = z.strictObject({ placed: placedReasonSchema });
export type RequestActionReason = z.infer<typeof requestActionReasonSchema>;

export const actionReasonSchema = z.strictObject({
  placed: placedReasonSchema.optional(), trigger: triggerReasonSchema.optional(),
}).refine(reason => reason.placed !== undefined || reason.trigger !== undefined, 'A reason needs placed or trigger');

export type ActionReason = z.infer<typeof actionReasonSchema>;
export type TakenReason = z.infer<typeof takenReasonSchema>;
export type PlacedReason = z.infer<typeof placedReasonSchema>;
export type TriggerReason = z.infer<typeof triggerReasonSchema>;

export const decisionOriginSchema = z.enum(['request', 'answer', 'release', 'stop', 'review', 'own_done', 'standalone']);
export const resultDecisionSchema = z.strictObject({
  id: id, task: id, source: id, at: z.string(), origin: decisionOriginSchema,
  actor: z.enum(['user', 'coordinator', 'agent']), actorTask: id.nullable(), actorPlacement: id.nullable(),
  actorRun: id.nullable(), actorContext: z.strictObject({ kind: z.literal('main'), provider: z.enum(['claude', 'codex', 'mcp']),
    conversationId: z.string(), quote: z.string().optional(), message: z.string().optional() }).nullable(), subjectRequest: id.nullable(), subjectRun: id.nullable(), subjectLog: id.nullable(),
  question: id.nullable(), taken: takenReasonSchema,
});
export type ResultDecision = z.infer<typeof resultDecisionSchema>;
