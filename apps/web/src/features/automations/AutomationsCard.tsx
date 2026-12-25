import { useTranslation } from "react-i18next";
import { GearButton } from "@/components/ui/gear-button";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { OnlyThisTask, useOnlyThisTask } from "@/features/inbox/OnlyThisTask";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { AutomationLine, RunLine } from "./BesideRows";
import { useAutomationsBeside } from "./data";
import { openAutomations } from "./open";

/** How many automations, and how many of their runs, the card lists. */
const SHOWN = 3;

/** What an Overview card says of the automations: the ones that ran last, then their latest runs. */
export function AutomationsCardBody({ task }: { task: string }) {
  const { t } = useTranslation("automations");
  const only = useOnlyThisTask("automations");
  const { automations, runs, error, retry } = useAutomationsBeside(task, only);
  const { value: open } = useVisibleTaskTab(task, ref => ref.kind === "automation" ? `${ref.automationId}:${ref.runNumber ?? ""}` : undefined);
  if (!automations || !runs) return error ? <ReadFailure what={t("list.failed")} error={error} retry={retry} /> : <RegionSkeleton shape="rows" rows={6} />;
  if (!automations.length) return <p data-widget-meta className="m-0 py-1">{t(only ? "taskTab.empty" : "empty.title")}</p>;
  const ran = runs.filter(run => run.state !== "skipped").slice(0, SHOWN);
  return <>
    <ul className="m-0 list-none p-0">{automations.slice(0, SHOWN).map(automation =>
      <AutomationLine key={automation.id} automation={automation} active={open === `${automation.id}:`} onOpen={() => openInboxAutomationRun(task, automation.id)} />)}</ul>
    <h4 data-widget-meta className="mt-2 mb-0.5 font-normal">{t("taskTab.latestRuns")}</h4>
    {ran.length ? <ul className="m-0 list-none p-0">{ran.map(run =>
      <RunLine key={`${run.automationId}:${run.number}`} run={run} active={open === `${run.automationId}:${run.number}`}
        onOpen={() => openInboxAutomationRun(task, run.automationId, run.number)} />)}</ul>
      : <p data-widget-meta className="m-0 py-1">{t(only ? "taskTab.noRuns" : "runs.empty")}</p>}
  </>;
}

export function AutomationsCardActions() {
  const { t } = useTranslation("automations");
  return <><OnlyThisTask content="automations" /><GearButton data-automations-open-screen label={t("openScreen")} onClick={openAutomations} /></>;
}
