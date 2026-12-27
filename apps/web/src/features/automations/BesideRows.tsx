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
      end={<AutomationMark automation={automation} attention={failure && !automation.enabled ? attention : null} switched={switched} />} />
    {switched && <div className="flex w-10 flex-none justify-end"><AutomationToggle automation={automation} variant="row"
      onNeedSetup={() => { onOpen(); useFocusBeforeOn.setState(automation.id, true); }} /></div>}
  </li>;
}

/** Runs of one automation that came one after another and ended the same, newest first, listed as one row. */
export type RunGroup = { key: string; runs: Run[] };
/** A group's `key` stays while later runs join it and while its oldest ones pass the end of what is read. */
export function groupRuns(runs: readonly Run[], words: (run: Run) => string): RunGroup[] {
  const groups: Run[][] = [];
  for (const run of runs) {
    const last = groups.at(-1), beside = last?.[0];
    if (last && beside && beside.automationId === run.automationId && beside.state === run.state && beside.kind === run.kind && words(beside) === words(run)) last.push(run);
    else groups.push([run]);
  }
  return groups.map((group, index) => {
    const oldest = group.at(-1)!;
    return { key: `${oldest.automationId}:${index === groups.length - 1 ? "end" : oldest.number}`, runs: group };
  });
}

/** What a run did or why it did not go through, however many times it did so. */
export const useRunWords = () => {
  const { t } = useTranslation("automations");
  return (run: Run) => runWords(t, { ...run, folded: undefined });
};

/** Runs listed beside a task as one row, newest first: whose they are and when, over how they went. */
export function RunLine({ runs, name, time, active, onOpen }: { runs: readonly Run[]; name: string; time: string; active?: boolean; onOpen: () => void }) {
  const { t } = useTranslation("automations");
  const run = runs[0]!, times = runs.reduce((sum, each) => sum + (each.folded ?? 0) + 1, 0);
  const words = useRunWords()(run), outcome = outcomeWord(t, run), failed = run.state === "failed";
  return <li data-automation-run={`${run.automationId}:${run.number}`} data-motion-key={runs.map(each => `${each.automationId}:${each.number}`).join(" ")}>
    <ScanRow active={active} onOpen={onOpen} mark={<RunMark run={run} />} title={name} hint={words}
      second={<Said failure={failed && outcome}>{failed && words === outcome ? null : words}</Said>}
      end={<span className="flex flex-none items-center gap-2 text-xs text-soft tabular-nums">
        {times > 1 && <span>{t("list.runs", { count: times })}</span>}
        {run.kind === "trial" && <Tag data-automation-trial>{t("origin.trial")}</Tag>}
        <time dateTime={run.at}>{time}</time>
      </span>} />
  </li>;
}
