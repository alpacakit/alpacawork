import type { AiRow, ServerSettings } from "@alpacawork/contract";
import type { AgentDraft, AgentsDraft } from "@/features/panels/agent-settings-draft";
import { coordinatorStart, readStack, startValues } from "@/features/panels/ai-stack-draft";
import { serverAgentsYaml } from "@/features/panels/server-agent-draft";
import { configYaml } from "@/features/panels/settings-draft";
import { chosenAgents, type AgentSwitches, type StartAgent } from "./rules";

type Values = Record<string, string | null>;

/**
 * An AI stack once setup's choices apply, or null when the saved one already matches: the first AI chosen here is row 1
 * (the saved row of that agent moved up with its values, else a new row on `start`'s values). Other saved rows,
 * including those of profiles switched off, keep their order.
 */
export function setupStack(stack: readonly AiRow[], agents: readonly AgentDraft[], first: string | null,
  start: (agent: AgentDraft) => Values = startValues): AiRow[] | null {
  let rows = [...stack];
  const firstAgent = first ? agents.find(agent => agent.name === first) : undefined;
  if (firstAgent) {
    const at = rows.findIndex(row => row.agent === firstAgent.name);
    const head = at === -1 ? { agent: firstAgent.name, values: start(firstAgent) } : rows[at]!;
    rows = [head, ...rows.filter((_, index) => index !== at)];
  }
  return JSON.stringify(rows) === JSON.stringify(stack) ? null : rows;
}

/**
 * What leaving the agents step writes with config/set, or null when config.yaml already holds the choice: the agents
 * (the switches and their order, chosenAgents) and the AI stacks, read and written as the server settings do, so the
 * first AI chosen here is the one a request starts on (tasks' stack). If the input's order is unsaved, the server
 * starts it on that same agent at `low` where supported. Saved choices of switched-off profiles are kept.
 */
export function setupSave(loaded: ServerSettings, drafts: AgentsDraft, rows: readonly StartAgent[], on: AgentSwitches,
  first: string | null): { config: string; agents: string } | null {
  const chosen = chosenAgents(drafts.agents, rows, on, first);
  const agents = chosen ?? drafts.agents;
  const stack = setupStack(loaded.aiStack ?? [], agents, first);
  const coordinator = loaded.coordinatorAiStack && setupStack(loaded.coordinatorAiStack, agents, first, coordinatorStart);
  if (!chosen && !stack && !coordinator) return null;
  const yaml = serverAgentsYaml({ agents: { ok: true, value: { ...drafts, agents } } });
  if (!yaml.ok) throw new Error("Invalid agent settings");
  return { config: configYaml({ limits: loaded.limits, agents: { ok: true, value: { ...drafts, agents } }, ...stack ? { aiStack: readStack(stack) } : {},
    ...coordinator ? { coordinatorAiStack: readStack(coordinator) } : {} }), agents: yaml.value };
}
