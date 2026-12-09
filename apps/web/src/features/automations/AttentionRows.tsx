import type { CSSProperties, ReactNode } from "react";
import { TaskId } from "@/components/ui/task-id";
import { cn } from "@/lib/utils";
import { useNarrow, useViewStore } from "@/state/view-store";
import { RowLines, RowLineTitle } from "@/features/tree/RowLines";
import { AttentionLabel, AutomationMark, BuiltinMark } from "./AutomationMark";
import { useAutomationsAttention } from "./data";
import { openAutomation } from "./open";

/** How many automations ask for a look on the home list (its waiting section counts them with its tasks). */
export const useHomeAttention = () => useAutomationsAttention().length;

export function AutomationAttentionRows({ width, edge }: { width: CSSProperties; edge: string | false }) {
  const items = useAutomationsAttention();
  const open = useViewStore(state => state.automation?.id ?? null);
  const narrow = useNarrow();
  if (!items.length) return null;
  return <ul data-home-automations className="m-0 list-none p-0">{items.map(({ automation, attention }) => {
    const current = open === automation.id;
    const press = (content: ReactNode, layout: string, describedBy?: string) => <button type="button"
      aria-current={current ? "true" : undefined} aria-describedby={describedBy} onClick={() => openAutomation(automation.id)}
      className={cn(layout, "after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring")}>
      {content}
    </button>;
    const showingAttention = attention.display.label !== "mark.awaiting";
    const id = <TaskId id={automation.id} className="flex-none text-xs text-muted tabular-nums" />;
    const mark = <AutomationMark automation={automation} showingAttention={showingAttention} />;
    const builtin = automation.builtin && <BuiltinMark />;
    const status = showingAttention && <AttentionLabel attention={attention} />;
    return <li key={automation.id} data-home-automation={automation.id} className="border-b border-rule">
      <div style={width} className={cn("sticky left-0 flex", current ? "bg-row-picked" : "bg-bg hover:bg-row-hover", edge)}>
        {narrow ? <RowLines title={press} name={<RowLineTitle>{automation.name}</RowLineTitle>}>
          {id}{builtin}{mark}<span aria-hidden className="ms-auto w-0 text-sm">{"\u200b"}</span>{status}
        </RowLines> : <div className="flex h-8 w-full min-w-0 items-center gap-1.5 pr-2 pl-list-text">
          {press(<>{id}<span dir="auto" className="min-w-0 truncate text-base">{automation.name}</span></>, "flex min-w-0 items-center gap-1.5 text-start")}
          {builtin}{mark}{status && <span className="ms-auto min-w-0 text-sm text-muted">{status}</span>}
        </div>}
      </div>
    </li>;
  })}</ul>;
}
