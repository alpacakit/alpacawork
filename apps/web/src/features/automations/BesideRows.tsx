import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { Tag } from "@/components/ui/tag";
import { ScanRow } from "@/features/inbox/ScanRow";
import { useNow } from "@/state/clock";
import { automationAttention, isFailing } from "./attention";
import { AutomationMark } from "./AutomationMark";
import { AutomationToggle } from "./AutomationToggle";
import { useUpcoming } from "./data";
import { describeAutomation } from "./filters";
import { useFocusBeforeOn } from "./open";
import { RunMark } from "./RunParts";
import type { ListedAutomation, Run } from "./shape";
import { nextText, outcomeWord, runWords } from "./words";

/** A row's second line: a failure in red first, as what does not fit is cut at the end. */
function Said({ failure, children }: { failure?: string | false | null; children: ReactNode }) {
  const { t } = useTranslation("automations");
  return <>{failure && <span className="font-semibold text-error">{failure}</span>}{failure && children && t("join")}{children}</>;
}

/**
 * An automation listed beside a task: its name over how it stands (a failure, when it runs next, what starts it), and
 * whether it is on, which `switched` lets be changed.
 */
export function AutomationLine({ automation, switched, active, onOpen }: {
  automation: ListedAutomation; switched?: boolean; active?: boolean; onOpen: () => void;
}) {
  const { t, i18n } = useTranslation("automations");
  const next = useUpcoming(automation, automation.enabled), now = useNow();
  const attention = automationAttention(automation), failure = isFailing(automation) && attention ? attention.display : null;
  return <li data-automation-row={automation.id} data-motion-key={automation.id} data-motion-row="" className="flex items-center">
    <ScanRow className="flex-1" active={active} onOpen={onOpen} title={automation.name} hint={automation.name}
      mark={failure ? <Icon name={failure.icon} className="size-4 text-error" /> : <Icon name="automation" className="size-4 text-soft" />}
      second={<Said failure={failure && t(failure.label)}>
        {automation.enabled && next && `${t("list.nextAt", { time: nextText(t, next, new Date(now), i18n.language) })}${t("join")}`}{describeAutomation(t, automation).label}
      </Said>}
      end={<AutomationMark automation={automation} attention={failure && !automation.enabled ? attention : null} listed={switched} />} />
    {switched && <div className="flex w-10 flex-none justify-end"><AutomationToggle automation={automation} variant="row"
      onNeedSetup={() => { onOpen(); useFocusBeforeOn.setState(automation.id, true); }} /></div>}
  </li>;
}

/** Runs of one automation that came one after another and ended the same, said once. */
export type RunGroup = { run: Run; times: number };
export function groupRuns(runs: readonly Run[], words: (run: Run) => string): RunGroup[] {
  const groups: RunGroup[] = [];
  for (const run of runs) {
    const last = groups.at(-1), times = (run.folded ?? 0) + 1;
    if (last && last.run.automationId === run.automationId && last.run.state === run.state && last.run.kind === run.kind && words(last.run) === words(run)) last.times += times;
    else groups.push({ run, times });
  }
  return groups;
}

/** What a run did or why it did not go through, however many times it did so. */
export const useRunWords = () => {
  const { t } = useTranslation("automations");
  return (run: Run) => runWords(t, { ...run, folded: undefined });
};

/** Runs listed beside a task: whose they are and when, over how they went. */
export function RunLine({ group: { run, times }, name, time, active, onOpen }: { group: RunGroup; name: string; time: string; active?: boolean; onOpen: () => void }) {
  const { t } = useTranslation("automations");
  const words = useRunWords()(run), outcome = outcomeWord(t, run), failed = run.state === "failed";
  return <li data-automation-run={`${run.automationId}:${run.number}`} data-motion-key={`${run.automationId}:${run.number}`}>
    <ScanRow active={active} onOpen={onOpen} mark={<RunMark run={run} />} title={name} hint={words}
      second={<Said failure={failed && outcome}>{failed && words === outcome ? null : words}</Said>}
      end={<span className="flex flex-none items-center gap-2 text-xs text-soft tabular-nums">
        {times > 1 && <span>{t("list.runs", { count: times })}</span>}
        {run.kind === "trial" && <Tag data-automation-trial>{t("origin.trial")}</Tag>}
        <time dateTime={run.at}>{time}</time>
      </span>} />
  </li>;
}
