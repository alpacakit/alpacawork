import { z } from 'zod';
import { defaultAgentOrder } from './agent-adapters.js';
import { selectionSchema } from './agent-settings.js';

export const aiRowSchema = z.object({
  agent: z.string().regex(/^[a-z][a-z0-9_-]*$(?![\s\S])/),
  values: selectionSchema,
}).strict();
export type AiRow = z.infer<typeof aiRowSchema>;
export const aiStackSchema = z.array(aiRowSchema);

/** Keep the configured order and values, then fill in enabled profiles from the agent list. */
export function completeAiStack<Row extends { agent: string }, Agent extends { enabled?: boolean }>(
  configured: readonly Row[], agents: readonly (readonly [string, Agent])[],
  defaults: (name: string, agent: Agent) => Row, first?: string,
): Row[] {
  const enabled = new Map(agents.filter(([, agent]) => agent.enabled !== false));
  const rows = configured.filter(row => enabled.has(row.agent));
  const included = new Set(rows.map(row => row.agent));
  const automatic: Row[] = [];
  for (const [name, agent] of defaultAgentOrder([...enabled], ([name]) => name)) {
    if (included.has(name)) continue;
    const row = defaults(name, agent);
    if (!rows.length && name === first) automatic.unshift(row);
    else automatic.push(row);
  }
  return [...rows, ...automatic];
}

const explicitAiRowSchema = aiRowSchema.partial({ values: true });
const prefix = z.array(z.union([explicitAiRowSchema, z.literal('stop')]));
const stopsAtEnd = (items: z.infer<typeof prefix>) => {
  const stop = items.indexOf('stop');
  return stop === -1 || stop === items.length - 1;
};
export const aiStackPrefixSchema = prefix.min(1).refine(stopsAtEnd, 'Stop must be the last item');
export const modelOrderPrefixSchema = prefix.refine(stopsAtEnd, 'Stop must be the last item');
export type AiStackPrefix = z.infer<typeof aiStackPrefixSchema>;
