import { memo, type ReactElement } from "react";
import { useServerSettings } from "@/data/queries";
import { agentColor, agentKind, agentLetters, modelAgent } from "@/domain/agent-mark";
import { cn } from "@/lib/utils";
import { AGENT_LOGOS, ROOMY_LOGOS } from "./agent-logos";
import { TextMark } from "./text-mark";

/**
 * An agent's mark, one part for every place that names an agent: before its name where the name is written, or in its
 * place where there is no room (then `label` says the name). An agent of a kind alpacawork knows wears that kind's logo
 * (agent-logos), whatever its own name; any other, a round badge of two letters in a colour of its own
 * (domain/agent-mark). Its size follows the text around it, so it sits on the line wherever it stands. A logo keeps its
 * maker's inks, so it is never dimmed: what a faded one would say is said beside it.
 */
export const AgentMark = memo(function AgentMark({ name, model, kind: given, label, roomy, className }: {
  /** The agent's name as configured (claude, codex, inkling), or a kind's own id where only the kind is known. */
  name?: string;
  /** Where only the model is known (the analysis by model): the agent is read from it (modelAgent). */
  model?: string;
  /** The agent's kind when the place already knows it; otherwise it is read from the settings. */
  kind?: string;
  label?: boolean;
  /** The place leaves 8px clear round a 16 × 20px mark, on a neutral ground: what ROOMY_LOGOS need. */
  roomy?: boolean;
  className?: string;
}) {
  const { data } = useServerSettings();
  const agents = data?.agents;
  const who = name !== undefined ? { name, kind: agentKind(name, given ?? agents?.[name]?.adapter) } : model ? modelAgent(model, agents, data?.modelLists) : null;
  if (!who) return null;
  const words = label ? name ?? model : undefined;
  const a11y = { role: words ? "img" : undefined, "aria-label": words, "aria-hidden": words ? undefined : true } as const;
  // The name a pointer's tip shows on the mark is the `title` of a box round the drawing, as on every other part: a
  // screen that draws its own tips for titles finds it there (a drawing's own <title> is not an attribute).
  const named = (drawing: ReactElement) => words ? <span title={words} className="inline-flex flex-none">{drawing}</span> : drawing;
  const roomier = roomy && who.kind ? ROOMY_LOGOS[who.kind] : undefined;
  const logo = roomier ?? (who.kind ? AGENT_LOGOS[who.kind] : undefined);
  if (logo) return named(<svg data-agent-mark={who.kind} viewBox={logo.viewBox} shapeRendering={roomier && "crispEdges"} {...a11y}
    className={cn("inline-block flex-none overflow-visible", roomier ? [className, roomier.size] : ["size-[1.15em]", className], "opacity-100")}>
    {"image" in logo ? <image href={logo.image} width={logo.units} height={logo.units} />
      : logo.paths.map(path => <path key={path.d} d={path.d} fillRule={path.evenOdd && "evenodd"} style={{ fill: path.fill }} />)}
  </svg>);
  const letters = agentLetters(who.name);
  // One drawing, circle and letters: the letters' middle is the circle's (their capitals' middle at 0.35em below the
  // centre line), whatever font the page has.
  return named(<svg data-agent-mark={letters} viewBox="0 0 24 24" {...a11y} className={cn("inline-block size-[1.15em] flex-none overflow-visible select-none", className)}>
    <circle cx={12} cy={12} r={11.5} fill={agentColor(who.name)} />
    <text x={12} y={12} dy="0.35em" textAnchor="middle" fontSize={13} fontWeight={600} fill="#fff" letterSpacing={-0.4}>{letters}</text>
  </svg>);
});

/**
 * An agent's mark set in running text (a table's name, a line of words): a step over the text, centred on its capitals
 * (TextMark), with a little room before the name. With no agent to mark, nothing takes room.
 */
export function InlineAgentMark({ name, model }: { name?: string; model?: string }) {
  return <TextMark><AgentMark name={name} model={model} className="me-[0.4em] size-[1.07em]" /></TextMark>;
}
