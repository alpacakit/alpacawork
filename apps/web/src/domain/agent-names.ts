/** The services' own names for each kind of agent, untranslated: the product's full name and the short one a bar has room for. */
import type { BuiltinAdapterId } from "@alpacawork/contract/agent-adapters";

export const AGENT_NAMES: Record<BuiltinAdapterId, { product: string; short: string }> = {
  claude: { product: "Claude Code", short: "Claude" },
  codex: { product: "Codex", short: "Codex" },
  grok: { product: "Grok Build", short: "Grok" },
  agy: { product: "Antigravity", short: "Antigravity" },
  pi: { product: "pi", short: "pi" },
  copilot: { product: "GitHub Copilot", short: "Copilot" },
  opencode: { product: "OpenCode", short: "OpenCode" },
};

/** An agent's short name as the screen says it: the service's for one named after its kind, else the name as configured. */
export const agentShortName = (name: string) => Object.hasOwn(AGENT_NAMES, name) ? AGENT_NAMES[name as BuiltinAdapterId].short : name;
