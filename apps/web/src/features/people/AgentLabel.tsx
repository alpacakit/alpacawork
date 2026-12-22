import type { ComponentProps } from "react";
import type { ModelLabel } from "@/domain/agent-label";
import { AgentMark } from "@/components/ui/agent-mark";
import { TextMark } from "@/components/ui/text-mark";
import { cn } from "@/lib/utils";

/**
 * A narrow agent label gives space to effort first; only the name is ellipsized (`joined` aside). It is cut across only:
 * cut all round, a small step's tight line cut its g and p off below. The agent's mark stands before it (AgentMark):
 * from `agent` when the place knows who ran, else from the model the label names, centred on the name's capitals
 * (TextMark). Without `mark` (where a mark of its own already stands beside it, as on the Coordinator's usage ring) the name stands alone. The name and the effort are boxed to their capitals (cap-box), so the label is as tall as its mark: a row
 * that centres it centres the letters, and one that lines it up on a baseline lines up the name's.
 * `joined` (a History row's head): that line can be too short to keep the effort and still name the agent, so the name and
 * effort run on as one line of words, cut at its end, at every width; the label's title still says both.
 */
export function AgentLabel({ label, agent, mark = true, wrap = false, joined = false, markClassName, className, ...props }: ComponentProps<"span"> & { label: ModelLabel; agent?: string; mark?: boolean; wrap?: boolean; joined?: boolean; markClassName?: string }) {
  const icon = mark && <TextMark className={markClassName}><AgentMark name={agent} model={agent ? undefined : label.name} className="mr-[0.35em]" /></TextMark>;
  const name = <span data-agent-name className={joined ? undefined : cn("col-start-2 min-w-0", wrap ? "cap-box wrap-anywhere" : "cap-truncate")}>{label.name}</span>;
  const effort = <span data-agent-effort className={joined ? undefined : "col-start-3 cap-box whitespace-nowrap"}>{label.suffix}</span>;
  return <span {...props} title={label.full} aria-label={label.full} className={cn("min-w-0 max-w-full items-baseline",
    wrap ? "inline-flex flex-wrap gap-y-1" : "inline-grid grid-cols-[auto_minmax(0,1fr)_auto]", className)}>
    {wrap ? <><span className="inline-flex min-w-0 max-w-full items-baseline">{icon}{name}</span>{effort}</>
      // Its box stands in the name's column, which asks for no width of its own, so it takes only what the line has.
      : joined ? <>{icon}<span className="col-start-2 min-w-0 cap-truncate">{name}{effort}</span></>
      : <>{icon}{name}{effort}</>}
  </span>;
}
