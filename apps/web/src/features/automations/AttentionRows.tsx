import type { CSSProperties, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { TaskId } from "@/components/ui/task-id";
import { cn } from "@/lib/utils";
import { useNarrow, useViewStore } from "@/state/view-store";
import { RowLines, RowLineTitle } from "@/features/tree/RowLines";
import { AttentionLabel, AutomationMark, BuiltinMark } from "./AutomationMark";
import { useAutomationsAttention } from "./data";
import { openAutomation, openAutomationsList } from "./open";

/**
 * How many rows automations contribute to the home's waiting section: 0 when none ask for attention,
 * or 1 compact row (either the single automation itself, or a summary row when multiple need attention).
 */
export const useHomeAttention = () => (useAutomationsAttention().length > 0 ? 1 : 0);

export function AutomationAttentionRows({ width, edge }: { width: CSSProperties; edge: string | false }) {
  const { t } = useTranslation("automations");
  const items = useAutomationsAttention();
  const open = useViewStore(state => state.automation?.id ?? null);
  const narrow = useNarrow();
  if (!items.length) return null;

  // When exactly one automation asks for attention, open it directly over the home list.
  if (items.length === 1) {
    const { automation, attention } = items[0]!;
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
    return <ul data-home-automations className="m-0 list-none p-0">
      <li data-home-automation={automation.id} className="border-b border-rule">
        <div style={width} className={cn("sticky left-0 flex", current ? "bg-row-picked" : "bg-bg hover:bg-row-hover", edge)}>
          {narrow ? <RowLines title={press} name={<RowLineTitle>{automation.name}</RowLineTitle>}>
            {id}{builtin}{mark}<span aria-hidden className="ms-auto w-0 text-sm">{"\u200b"}</span>{status}
          </RowLines> : <div className="flex h-8 w-full min-w-0 items-center gap-1.5 pr-2 pl-list-text">
            {press(<>{id}<span dir="auto" className="min-w-0 truncate text-base">{automation.name}</span></>, "flex min-w-0 items-center gap-1.5 text-start")}
            {builtin}{mark}{status && <span className="ms-auto min-w-0 text-sm text-muted">{status}</span>}
          </div>}
        </div>
      </li>
    </ul>;
  }

  // Multiple automations asking for attention collapse to one summary row so waiting tasks stay in view.
  const failed = items.filter(({ attention }) => attention.display.color === "text-error").length;
  const awaiting = items.filter(({ attention }) => attention.display.label === "mark.awaiting").length;
  const other = items.length - failed - awaiting;
  const parts: ReactNode[] = [];
  if (failed > 0) parts.push(<span key="failed" className="font-semibold text-error">{t("home.failedCount", { count: failed })}</span>);
  if (awaiting > 0) parts.push(<span key="awaiting" className="text-muted">{t("home.awaitingCount", { count: awaiting })}</span>);
  if (other > 0) parts.push(<span key="other" className="text-muted">{t("home.otherCount", { count: other })}</span>);
  const summary = parts.flatMap((part, at) => at > 0 ? [<span key={`j-${at}`} className="text-muted">{t("join")}</span>, part] : [part]);
  const press = (content: ReactNode, layout: string, describedBy?: string) => <button type="button"
    data-home-automations-open aria-describedby={describedBy} onClick={() => openAutomationsList()}
    className={cn(layout, "after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring")}>
    {content}
  </button>;

  return <ul data-home-automations className="m-0 list-none p-0">
    <li data-home-automation-summary className="border-b border-rule">
      <div style={width} className={cn("sticky left-0 flex bg-bg hover:bg-row-hover", edge)}>
        {narrow ? <RowLines title={press} name={<RowLineTitle>{t("list.title")}</RowLineTitle>}>
          <span className="text-xs tabular-nums">{summary}</span>
          <span aria-hidden className="ms-auto w-0 text-sm">{"\u200b"}</span>
          <span className="flex items-center gap-0.5 text-xs text-muted">{t("home.openList")}<Icon name="right" className="size-3" /></span>
        </RowLines> : <div className="flex h-8 w-full min-w-0 items-center gap-2 pr-2 pl-list-text">
          {press(<span className="truncate text-base">{t("list.title")}</span>, "flex min-w-0 items-center gap-1.5 text-start")}
          <span className="min-w-0 truncate text-sm tabular-nums">{summary}</span>
          <span className="ms-auto flex flex-none items-center gap-0.5 text-xs text-muted">{t("home.openList")}<Icon name="right" className="size-3.5" /></span>
        </div>}
      </div>
    </li>
  </ul>;
}
