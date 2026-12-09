import type { CSSProperties } from "react";
import { TaskId } from "@/components/ui/task-id";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { AttentionLabel, AutomationMark } from "./AutomationMark";
import { useAutomationsAttention } from "./data";
import { openAutomation } from "./open";

/** How many automations ask for a look on the home list (its waiting section counts them with its tasks). */
export const useHomeAttention = () => useAutomationsAttention().length;

export function AutomationAttentionRows({ width, edge }: { width: CSSProperties; edge: string | false }) {
  const items = useAutomationsAttention();
  const open = useViewStore(state => state.automation?.id ?? null);
  if (!items.length) return null;
  return <ul data-home-automations className="m-0 list-none p-0">{items.map(({ automation, attention }) =>
    <li key={automation.id} data-home-automation={automation.id} className="border-b border-rule">
      <button type="button" style={width} aria-current={open === automation.id ? "true" : undefined} onClick={() => openAutomation(automation.id)}
        className={cn("sticky left-0 flex h-8 w-full items-center gap-1.5 bg-bg pr-2 pl-list-text text-start hover:bg-row-hover aria-[current=true]:bg-row-picked", edge)}>
        <TaskId id={automation.id} className="flex-none text-xs text-muted tabular-nums" />
        <span dir="auto" className="min-w-0 truncate text-base">{automation.name}</span>
        <AutomationMark automation={automation} />
        {attention.display.label !== "mark.awaiting" && <span className="ms-auto flex min-w-0 shrink-0 text-sm text-muted narrow:text-xs">
          <AttentionLabel attention={attention} />
        </span>}
      </button>
    </li>)}</ul>;
}
