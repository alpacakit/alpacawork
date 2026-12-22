import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { TaskId } from "@/components/ui/task-id";
import { lazyModuleFailure } from "@/lib/lazy-module";
import { LazyFailureView, preloadOnIntent } from "@/lib/lazy-surface";
import { cn } from "@/lib/utils";
import { useViewStore } from "@/state/view-store";
import { automationAttention } from "./attention";
import { AttentionLabel, AutomationMark, BuiltinMark, ROW_COVER } from "./AutomationMark";
import { useAutomationsAttention, useAutomationsInView } from "./home-data";
import { automationsFaceSurface, automationWindowSurface } from "./lazy";
import { openAutomation, openAutomationsList } from "./open";

/**
 * How many rows automations contribute to the home's waiting section: 0 when none ask for attention,
 * or 1 compact row (either the single automation itself, or a summary row when multiple need attention).
 */
export const useHomeAttention = () => (useAutomationsAttention().length > 0 ? 1 : 0);

// Shaped and inset as the task rows under it, with the room a day heading keeps after a list.
const HOME_ROWS = "m-0 mb-(--inbox-sp-6) list-none p-0";
const HOME_ROW = "relative rounded-(--inbox-r-md)";
const HOME_COVER = cn(ROW_COVER, "after:rounded-(--inbox-r-md)");

export function AutomationAttentionRows({ stacked = false }: { stacked?: boolean } = {}) {
  const { t } = useTranslation("automations");
  const { automations, failed: readError, retry } = useAutomationsInView();
  const open = useViewStore(state => state.automation?.id ?? null);
  const metaId = useId();
  if (!automations) {
    const lazyFailure = lazyModuleFailure(readError);
    if (!lazyFailure) return null;
    return <ul data-home-automations className={HOME_ROWS}>
      <li data-home-automations-error className="px-(--inbox-row-pad) py-2">
        <LazyFailureView size="line" failure={lazyFailure} retry={retry} />
      </li>
    </ul>;
  }
  const items = automations.flatMap(automation => {
    const attention = automationAttention(automation);
    return attention ? [{ automation, attention }] : [];
  });
  if (!items.length) return null;

  // When exactly one automation asks for attention, open it directly over the home list.
  if (items.length === 1) {
    const { automation, attention } = items[0]!;
    const current = open === automation.id;
    const id = <TaskId id={automation.id} className="flex-none text-xs text-muted tabular-nums" />;
    const mark = <AutomationMark automation={automation} attention={attention} />;
    const builtin = automation.builtin && <BuiltinMark />;
    const status = <AttentionLabel attention={attention} />;
    return <ul data-home-automations className={HOME_ROWS}>
      <li data-home-automation={automation.id} className={cn(HOME_ROW, current ? "bg-row-picked" : "hover:bg-row-hover")}>
        {/* A narrow column takes the two lines of the task rows under it, set by the list's own row type. */}
        {stacked ? <div className="relative px-(--inbox-row-pad) py-(--inbox-row-py)">
          <button type="button" aria-current={current ? "true" : undefined} aria-describedby={metaId}
            {...preloadOnIntent(automationWindowSurface)} onClick={() => openAutomation(automation.id)}
            className={cn("flex w-full min-w-0 text-start", HOME_COVER)}>
            {/* Full ink on the name itself: the task rows' second ink means "read", which this row never is. */}
            <span data-inbox-row-title className="min-w-0 flex-1">
              <span dir="auto" className="block truncate text-ink">{automation.name}</span>
            </span>
          </button>
          <div id={metaId} data-inbox-row-meta className="flex min-w-0 items-baseline gap-x-(--inbox-sp-3) text-xs">
            {status}<TaskId id={automation.id} className="flex-none tabular-nums" />{builtin}{mark}
          </div>
        </div> : <div className="relative flex h-(--inbox-row-h) w-full min-w-0 items-center gap-1.5 px-(--inbox-row-pad)">
          <button type="button" aria-current={current ? "true" : undefined} {...preloadOnIntent(automationWindowSurface)} onClick={() => openAutomation(automation.id)}
            className={cn("flex min-w-0 items-center gap-1.5 text-start", HOME_COVER)}>
            {id}<span dir="auto" className="min-w-0 truncate text-base">{automation.name}</span>
          </button>
          {builtin}{mark}<span className="ms-auto min-w-0 truncate text-sm text-muted">{status}</span>
        </div>}
      </li>
    </ul>;
  }

  // Multiple automations asking for attention collapse to one summary row so waiting tasks stay in view.
  const failed = items.filter(({ attention }) => attention.display.color === "text-error").length;
  const awaiting = items.filter(({ attention }) => attention.display.label === "mark.awaiting").length;
  const other = items.length - failed - awaiting;
  const parts: ReactNode[] = [];
  if (failed > 0) parts.push(<span key="failed" className="font-semibold text-error">{t("home.failedCount", { count: failed })}</span>);
  if (awaiting > 0) parts.push(<span key="awaiting" className="text-turn">{t("home.awaitingCount", { count: awaiting })}</span>);
  if (other > 0) parts.push(<span key="other" className="text-muted">{t("home.otherCount", { count: other })}</span>);
  const summary = parts.flatMap((part, at) => at > 0 ? [<span key={`j-${at}`} className="text-muted">{t("join")}</span>, part] : [part]);

  return <ul data-home-automations className={HOME_ROWS}>
    <li data-home-automation-summary className={cn(HOME_ROW, "hover:bg-row-hover")}>
      <div className="relative flex h-(--inbox-row-h) w-full min-w-0 items-center gap-2 px-(--inbox-row-pad) narrow:h-auto narrow:min-h-11 narrow:py-2">
        <button type="button" data-home-automations-open {...preloadOnIntent(automationsFaceSurface)} onClick={openAutomationsList}
          className={cn("flex min-w-0 items-center gap-1.5 text-start", HOME_COVER)}>
          <span className="truncate text-base">{t("list.title")}</span>
        </button>
        <span className="min-w-0 truncate text-sm tabular-nums">{summary}</span>
        <span className="ms-auto flex flex-none items-center gap-0.5 text-xs text-muted">{t("home.openList")}<Icon name="right" className="size-3.5" /></span>
      </div>
    </li>
  </ul>;
}
