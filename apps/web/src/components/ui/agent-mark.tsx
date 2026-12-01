import { memo } from "react";
import { useServerSettings } from "@/data/queries";
import { agentColor, agentKind, agentLetters, modelAgent } from "@/domain/agent-mark";
import { cn } from "@/lib/utils";
import { AGENT_LOGOS, OPENCODE_LOGO } from "./agent-logos";
import { TextMark } from "./text-mark";

/**
 * An agent's mark, one part for every place that names an agent: before its name where the name is written, or in its
 * place where there is no room (then `label` says the name). An agent of a kind with a logo (Claude, Codex, Grok,
 * Copilot, pi) wears that logo; any other, a round badge of two letters in a colour of its own (domain/agent-mark). Its
 * size follows the text around it, so it sits on the line wherever it stands. OpenCode's logo keeps a fixed size and
 * clear space its maker asks for, so only a `roomy` place shows it, and the badge stands for it elsewhere.
 */
export const AgentMark = memo(function AgentMark({ name, model, kind: given, label, roomy, className }: {
  /** The agent's name as configured (claude, codex, inkling), or a kind's own id where only the kind is known. */
  name?: string;
  /** Where only the model is known (History's tags, the analysis by model): the agent is read from it (modelAgent). */
  model?: string;
  /** The agent's kind when the place already knows it; otherwise it is read from the settings. */
  kind?: string;
  label?: boolean;
  /** The place leaves 8px clear round a 16 × 20px mark, on a neutral ground and undimmed: what OpenCode's logo needs. */
  roomy?: boolean;
  className?: string;
}) {
  const { data } = useServerSettings();
  const agents = data?.agents;
  const who = name !== undefined ? { name, kind: agentKind(name, given ?? agents?.[name]?.adapter) } : model ? modelAgent(model, agents) : null;
  if (!who) return null;
  const logo = who.kind ? AGENT_LOGOS[who.kind] : undefined;
  const words = label ? name ?? model : undefined;
  const a11y = { role: words ? "img" : undefined, "aria-label": words, "aria-hidden": words ? undefined : true } as const;
  // A drawing's own title is what a pointer's tip shows on it.
  const tip = words && <title>{words}</title>;
  if (logo) return <svg data-agent-mark={who.kind} viewBox="0 0 24 24" fill="currentColor" {...a11y}
    className={cn("inline-block size-[1.15em] flex-none", className)}>
    {tip}
    {logo.map((path, i) => <path key={i} d={path.d} fill={path.fill} fillRule={path.fillRule} clipRule={path.clipRule} />)}
  </svg>;
  if (roomy && who.kind === "opencode") return <svg data-agent-mark={who.kind} viewBox={OPENCODE_LOGO.viewBox} {...a11y}
    className={cn("inline-block flex-none", className, "h-5 w-4")}>
    {tip}
    <path d={OPENCODE_LOGO.shade.d} style={{ fill: OPENCODE_LOGO.shade.fill }} />
    <path d={OPENCODE_LOGO.outline} style={{ fill: OPENCODE_LOGO.ink }} />
  </svg>;
  const letters = agentLetters(who.name);
  // One drawing, circle and letters: the letters' middle is the circle's (their capitals' middle at 0.35em below the
  // centre line), whatever font the page has.
  return <svg data-agent-mark={letters} viewBox="0 0 24 24" {...a11y} className={cn("inline-block size-[1.15em] flex-none overflow-visible select-none", className)}>
    {tip}
    <circle cx={12} cy={12} r={11.5} fill={agentColor(who.name, who.kind)} />
    <text x={12} y={12} dy="0.35em" textAnchor="middle" fontSize={13} fontWeight={600} fill="#fff" letterSpacing={-0.4}>{letters}</text>
  </svg>;
});

/**
 * An agent's mark set in running text (a table's name, a line of words): a step over the text, centred on its capitals
 * (TextMark), with a little room before the name. With no agent to mark, nothing takes room.
 */
export function InlineAgentMark({ name, model }: { name?: string; model?: string }) {
  return <TextMark><AgentMark name={name} model={model} className="me-[0.4em] size-[1.07em]" /></TextMark>;
}
