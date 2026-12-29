import { useTranslation } from "react-i18next";
import { TAB, TabLabel, TabMarker } from "@/components/ui/tabs";
import { preloadOnIntent } from "@/lib/lazy-surface";
import { cn } from "@/lib/utils";
import { currentReader, faceOf, useViewStore, type FaceName } from "@/state/view-store";
import { closeAnalysisLayer, closeBeside } from "@/state/history-step";
import { analysisViewSurface } from "@/features/analysis/lazy";
import { openAnalysis } from "@/features/analysis/open";
import { analysisSurfaces } from "@/features/analysis/place";
import { changeHistoryFaceSurface } from "@/features/change-history/lazy";
import { openChangeHistory, returnToChangeList } from "@/features/change-history/open";
import { returnToTasks } from "@/features/inbox/task-face";

/**
 * The bar's faces, beside the project's name: the list of tasks to work with (Use), what the records count (Analysis),
 * and the unified Change History. Each face is the whole screen; the switch stays in one place on every face. Coming back
 * finds each face as it was left. The automations are opened from their own list, among the tasks. `onChose` follows a
 * choice (the folded bar's menu closes).
 */
export function FaceSwitch({ className, onChose }: { className?: string; onChose?: () => void }) {
  const { t } = useTranslation("chrome");
  const automations = useViewStore(state => state.automations);
  const analysis = useViewStore(state => state.analysis);
  const changes = useViewStore(state => state.changes);
  const beside = useViewStore(state => state.beside);
  const face = faceOf({ automations, analysis, changes });
  const show = (next: Exclude<FaceName, "automations">) => next === "analysis" ? openAnalysis()
    : next === "changes" ? openChangeHistory()
    : returnToTasks();
  const press = (next: Exclude<FaceName, "automations">) => {
    if (next !== face) show(next);
    // Analysis pressed while something is open over it (a list, the card, a tab beside it, a task): they close as × closes them.
    else if (face === "analysis" && (analysisSurfaces(analysis).length || beside || currentReader().address)) closeAnalysisLayer(0);
    else if (beside) closeBeside();
    else if (changes) returnToChangeList();
    onChose?.();
  };
  // On a phone the faces sit closer, so they stay whole beside the name in a longer language too.
  const item = cn(TAB, "focus-inset aria-[current=true]:font-semibold aria-[current=true]:text-ink narrow:px-1.5");
  return <div role="group" aria-label={t("face.label")} className={cn("relative flex max-w-full min-w-0 flex-none items-center gap-0.5 overflow-x-auto [scrollbar-width:none]", className)}>
    <TabMarker place current='[aria-current="true"]' />
    <button type="button" data-face="use" aria-current={face === "use" ? "true" : undefined} onClick={() => press("use")}
      className={item}><TabLabel>{t("face.use")}</TabLabel></button>
    <button type="button" data-face="analysis" aria-current={face === "analysis" ? "true" : undefined} {...preloadOnIntent(analysisViewSurface)} onClick={() => press("analysis")}
      className={item}><TabLabel>{t("face.analysis")}</TabLabel></button>
    <button type="button" data-face="changes" aria-current={face === "changes" ? "true" : undefined} {...preloadOnIntent(changeHistoryFaceSurface)} onClick={() => press("changes")}
      className={item}><TabLabel>{t("face.changes")}</TabLabel></button>
  </div>;
}
