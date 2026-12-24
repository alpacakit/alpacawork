import { type AgentModelLists } from '@alpacawork/contract';
import { AGENT_ADAPTERS, BUILTIN_ADAPTER_IDS, type BuiltinAdapterId } from "@alpacawork/contract/agent-adapters";

/** A name of no known kind takes one of these, the same one every time. */
const OTHER_COLORS = ["#9a7d5e", "#5e8790", "#946c83", "#73865e"];

/** The kind an agent's name runs, from its setting's `adapter`, or its own name when that is a kind's (claude, codex). */
export function agentKind(name: string, adapter: string | undefined): BuiltinAdapterId | null {
  const kind = adapter ?? name;
  return (BUILTIN_ADAPTER_IDS as readonly string[]).includes(kind) ? kind as BuiltinAdapterId : null;
}

/** Each kind's theme colour, lit round a task when one of its agents takes it up. */
const KIND_COLORS: Record<BuiltinAdapterId, string> = {
  claude: "var(--agent-claude)", codex: "var(--agent-codex)", agy: "var(--agent-agy)", grok: "var(--agent-grok)",
  copilot: "var(--agent-copilot)", pi: "var(--agent-pi)", opencode: "var(--agent-opencode)",
};

/** An agent's theme colour: its kind's, or else the one its name takes. */
export function agentTheme(name: string, adapter: string | undefined): string {
  const kind = agentKind(name, adapter);
  return kind ? KIND_COLORS[kind] : agentColor(name);
}

export function agentColor(name: string): string {
  let hash = 0;
  for (const character of name) hash = (hash * 31 + character.codePointAt(0)!) >>> 0;
  return OTHER_COLORS[hash % OTHER_COLORS.length]!;
}

/** The initials shown for an agent with no known kind. */
export function agentLetters(name: string): string {
  const words = name.split(/[-_\s]+/).filter(Boolean);
  if (words.length > 1) return (words[0]![0]! + words[1]![0]!).toUpperCase();
  const word = words[0] ?? "?";
  return word[0]!.toUpperCase() + (word[1] ?? "");
}

type Agents = Readonly<Record<string, { adapter?: string; params?: Readonly<Record<string, readonly string[]>> }>>;
/** The model families each kind's models are named after, for a model no setting lists. */
const MODEL_FAMILIES: readonly [RegExp, BuiltinAdapterId][] = [
  [/^(claude|opus|sonnet|haiku|fable)\b/i, "claude"], [/^(gpt|o\d|codex)\b/i, "codex"], [/^grok\b/i, "grok"],
];

const modelReference = (value: string): string => value.replace(/#.*$/, "");

/**
 * A full configured model reference identifies the agent. A bare model name uses the known model families first,
 * then the agent setting that offers it. Places with a Run or placement already know the agent's name.
 */
export function modelAgent(model: string, agents: Agents | undefined, lists?: AgentModelLists): { name: string; kind: BuiltinAdapterId | null } | null {
  const reference = modelReference(model.replace(/\(.*\)$/, ""));
  const bare = reference.replace(/^[^/]+\//, "");
  const profiles = Object.entries(agents ?? {});
  const offering = (id: string) => {
    const match = profiles.find(([, setting]) => setting.params?.model?.some(value => modelReference(value) === id));
    return match ? { name: match[0], kind: agentKind(match[0], match[1].adapter) } : null;
  };
  const configured = reference === bare ? null : offering(reference);
  if (configured) return configured;
  // A kind's own models and families identify a bare name even when another kind offers the same model.
  const discovered = profiles.find(([name]) => lists?.[name]?.models.some(model => model.id === bare || model.aliases.includes(bare)));
  if (discovered) return { name: discovered[0], kind: agentKind(discovered[0], discovered[1].adapter) };
  for (const kind of BUILTIN_ADAPTER_IDS)
    if (Object.hasOwn(AGENT_ADAPTERS[kind].contextDefaults, bare))
      return { name: kind, kind };
  const family = MODEL_FAMILIES.find(([pattern]) => pattern.test(bare))?.[1];
  return family ? { name: family, kind: family } : offering(bare);
}
