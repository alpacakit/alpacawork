import { useId } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureBody, MoreLine } from "@/components/ui/disclosure";
import { useViewStore } from "@/state/view-store";
import { cn } from "@/lib/utils";
import { OpenMark, PRESS } from "./parts";
import { spanLabel } from "./format";
import { useKept } from "./kept";
import { analysisFindingRules, isAnalysisCause } from "@alpacawork/contract/analysis";
import type { TasksView } from "./contract";

type Work = TasksView["activeWork"][number];
/** How many of the analysis tasks stand at once; the rest open from "more". */
const SHOWN = 3;

/**
 * What is being looked into or improved now (`activeWork`: the open tasks marked with what they are about), a thin
 * band under the span's switch, those waiting for you first and marked so; nothing when there are none. A row opens
 * the task over the face, as a row of a list does.
 */
export function WorkBand({ work }: { work: Work[] }) {
  const { t } = useTranslation("analysis");
  const [all, setAll] = useKept("allWork", false);
  const restId = useId();
  if (!work.length) return null;
  const rows = (items: readonly Work[]) => <ul>{items.map(item => <li key={item.id}>
    <button type="button" data-work-row={item.id}
      onClick={event => useViewStore.getState().openTask(item.id, { reader: true, returnTo: event.currentTarget })}
      className={cn("grid min-h-(--control) w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 rounded-inner px-2 text-start narrow:items-start narrow:py-1", PRESS)}>
      <span className="text-muted">{item.id}</span>
      {/* One line on a computer (title, then what it is about); two under a finger, what it is about under the title. */}
      <span className="flex min-w-0 items-baseline gap-x-3 narrow:block">
        <span dir="auto" className="truncate narrow:block">{item.title}</span>
        <span className="flex-none truncate text-xs text-soft narrow:block">{subjectWords(item.analysisSubject, t)}</span>
      </span>
      <span className={cn("flex items-baseline gap-0.5 text-xs whitespace-nowrap", item.userTurn ? "font-semibold text-turn" : "text-muted")}>
        {item.userTurn ? t("work.yourTurn") : t(`state.${item.state}`)}<OpenMark /></span>
    </button>
  </li>)}</ul>;
  return <section data-work-band="" data-fold-surface="" aria-label={t("work.title")} className="frame-box-2 frame-lined mb-6 border-line">
    <h2 className="px-2 text-xs text-soft">{t("work.title")}</h2>
    {rows(work.slice(0, SHOWN))}
    {work.length > SHOWN && <>
      <DisclosureBody id={restId} open={all} release>{rows(work.slice(SHOWN))}</DisclosureBody>
      <div className="px-2"><MoreLine open={all} aria-controls={restId} onClick={() => setAll(!all)}
        label={all ? t("work.fewer") : t("work.more", { count: work.length - SHOWN })} /></div>
    </>}
  </section>;
}

/** What an analysis task is about, in words: a kind of fix or a finding's rule, a task, or days. */
function subjectWords(subject: Work["analysisSubject"], t: (key: string, options?: Record<string, unknown>) => string) {
  if (subject.kind === "task") return t("work.aboutTask", { task: subject.task });
  if (subject.kind === "period") return t("work.aboutDays", { days: spanLabel(subject.from, subject.to) });
  const rule = (analysisFindingRules as readonly string[]).includes(subject.key);
  return t("work.aboutCause", { cause: t(rule ? `rule.${subject.key}` : isAnalysisCause(subject.key) ? `cause.${subject.key}` : `aspect.${subject.key}`) });
}
