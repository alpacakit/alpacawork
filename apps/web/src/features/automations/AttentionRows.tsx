import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { TaskId } from "@/components/ui/task-id";
import { lazyModuleFailure } from "@/lib/lazy-module";
import { LazyFailureView, preloadOnIntent } from "@/lib/lazy-surface";
import { useReadAutomation } from "@/features/inbox/automation-tab";
import { openAutomationBeside } from "@/features/inbox/state";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { automationAttention } from "./attention";
import { AttentionLabel, AutomationMark, BuiltinMark, ROW_COVER } from "./AutomationMark";
import { useAiLimit, useLimitUntil, useAutomationsAttention, useAutomationsInView } from "./home-data";
import { automationWindowSurface } from "./lazy";

/**
 * How many rows automations contribute to the home's waiting section: 0 when none ask for attention,
 * or 1 compact row (either the single automation itself, or a summary row for several, or for what holds up all of them).
 */
export function useHomeAttention() {
  const asking = useAutomationsAttention().length > 0, limited = useAiLimit() !== null;
  return asking || limited ? 1 : 0;
}

// Shaped and inset as the task rows under it, with the room a day heading keeps after a list.
const HOME_ROWS = "m-0 mb-6 list-none p-0";
const HOME_ROW = "relative rounded-control";

export function AutomationAttentionRows({ stacked = false }: { stacked?: boolean } = {}) {
  const { t } = useTranslation("automations");
  const { automations, failed: readError, retry } = useAutomationsInView();
  const open = useReadAutomation();
  const limit = useAiLimit(), limitUntil = useLimitUntil(limit);
  const metaId = useId();
  if (!automations) {
    const lazyFailure = lazyModuleFailure(readError);
    if (!lazyFailure) return null;
    return <ul data-home-automations className={HOME_ROWS}>
      <li data-home-automations-error className="px-pane py-2">
        <LazyFailureView size="line" failure={lazyFailure} retry={retry} />
      </li>
    </ul>;
  }
  const items = automations.flatMap(automation => {
    const attention = automationAttention(automation);
    return attention ? [{ automation, attention }] : [];
  });
  if (!items.length && !limit) return null;

  // When exactly one automation asks for attention and nothing else is to be said, open it directly over the home list.
  if (items.length === 1 && !limit) {
    const { automation, attention } = items[0]!;
    const current = open === automation.id;
    const id = <TaskId id={automation.id} className="flex-none text-xs text-muted tabular-nums" />;
    const mark = <AutomationMark automation={automation} attention={attention} />;
    const builtin = automation.builtin && <BuiltinMark />;
    const status = <AttentionLabel attention={attention} />;
    return <ul data-home-automations className={HOME_ROWS}>
      <li data-home-automation={automation.id} className={cn(HOME_ROW, current ? "bg-tint" : "hover:bg-hover")}>
        {/* A narrow column takes the two lines of the task rows under it, set by the list's own row type. */}
        {stacked ? <div className="relative px-pane py-2">
          <button type="button" aria-current={current ? "true" : undefined} aria-describedby={metaId}
            {...preloadOnIntent(automationWindowSurface)} onClick={() => openAutomationBeside(automation.id)}
            className={cn("flex w-full min-w-0 text-start", ROW_COVER)}>
            {/* Full ink on the name itself: the task rows' second ink means "read", which this row never is. */}
            <span data-inbox-row-title className="min-w-0 flex-1">
              <span dir="auto" className="block truncate text-ink">{automation.name}</span>
            </span>
          </button>
          <div id={metaId} data-inbox-row-meta className="flex min-w-0 items-baseline gap-x-3 text-xs">
            {status}<TaskId id={automation.id} className="flex-none tabular-nums" />{builtin}{mark}
          </div>
        </div> : <div className="relative flex min-h-(--control) w-full min-w-0 items-center gap-2 px-pane">
          <button type="button" aria-current={current ? "true" : undefined} {...preloadOnIntent(automationWindowSurface)} onClick={() => openAutomationBeside(automation.id)}
            className={cn("flex min-w-0 items-center gap-1.5 text-start", ROW_COVER)}>
            {id}<span dir="auto" className="min-w-0 truncate text-base">{automation.name}</span>
          </button>
          {builtin}{mark}<span className="ms-auto min-w-0 truncate text-sm text-muted">{status}</span>
        </div>}
      </li>
    </ul>;
  }

  // Several automations asking for attention, and the AI limit holding up all of them, make one summary row so waiting tasks stay in view.
  const failed = items.filter(({ attention }) => attention.display.color === "text-error").length;
  const awaiting = items.filter(({ attention }) => attention.display.label === "mark.awaiting").length;
  const other = items.length - failed - awaiting;
  const parts: ReactNode[] = [];
  if (failed > 0) parts.push(<span key="failed" className="font-semibold text-error">{t("home.failedCount", { count: failed })}</span>);
  if (awaiting > 0) parts.push(<span key="awaiting" className="text-turn">{t("home.awaitingCount", { count: awaiting })}</span>);
  if (other > 0) parts.push(<span key="other" className="text-muted">{t("home.otherCount", { count: other })}</span>);
  const summary = parts.flatMap((part, at) => at > 0 ? [<span key={`j-${at}`} className="text-muted">{t("join")}</span>, part] : [part]);

  return <ul data-home-automations className={HOME_ROWS}>
    <li data-home-automation-summary className={cn(HOME_ROW, "hover:bg-hover")}>
      <div className="flex min-h-(--control) w-full min-w-0 items-center gap-2 px-pane narrow:min-h-11 narrow:py-2">
        <button type="button" data-home-automations-open aria-describedby={limit ? metaId : undefined} onClick={() => useViewStore.getState().setList("automations")}
          className={cn("flex min-w-0 items-center gap-1.5 text-start", ROW_COVER)}>
          <span className="truncate text-base">{t("list.title")}</span>
        </button>
        <span className="min-w-0 truncate text-sm tabular-nums">{summary}</span>
        <span className="ms-auto flex flex-none items-center gap-0.5 text-xs text-muted">{t("home.openList")}<Icon name="right" className="size-3.5" /></span>
      </div>
      {limit && <p id={metaId} data-home-ai-limit className="m-0 -mt-1 truncate px-pane pb-2 text-xs font-medium text-error">{t("home.aiLimit", { time: limitUntil })}</p>}
    </li>
  </ul>;
}
