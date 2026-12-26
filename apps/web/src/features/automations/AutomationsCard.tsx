import { useState } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureBody, MoreLine } from "@/components/ui/disclosure";
import { GearButton } from "@/components/ui/gear-button";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { CardGuide } from "@/features/inbox/CardGuide";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { useOnlyThisTask } from "@/features/inbox/OnlyThisTask";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { AutomationLine, RunLine } from "./BesideRows";
import { useAutomationNames, useAutomationsBeside } from "./data";
import { openAutomations } from "./open";

/** How many automations the card lists until it is unfolded. */
const SHOWN = 3;

/** What an Overview card says of the automations: the ones that ran last, then their latest runs. */
export function AutomationsCardBody({ task }: { task: string }) {
  const { t } = useTranslation("automations");
  const only = useOnlyThisTask("automations"), names = useAutomationNames();
  const [whole, setWhole] = useState(false);
  const { automations, latestRuns, error, retry } = useAutomationsBeside(task, only);
  const { value: open } = useVisibleTaskTab(task, ref => ref.kind === "automation" ? `${ref.automationId}:${ref.runNumber ?? ""}` : undefined);
  if (!automations || !latestRuns) return error ? <ReadFailure what={t("list.failed")} error={error} retry={retry} /> : <RegionSkeleton shape="rows" rows={6} />;
  if (!automations.length) return only ? <CardGuide say={t("taskTab.empty")} />
    : <CardGuide say={t("inbox.widgets.guide.automations", { ns: "ui" })} onSetUp={openAutomations} />;
  const rows = (shown: typeof automations) => <ul className="m-0 list-none p-0">{shown.map(automation =>
    <AutomationLine key={automation.id} automation={automation} active={open === `${automation.id}:`} onOpen={() => openInboxAutomationRun(task, automation.id)} />)}</ul>;
  return <>
    {rows(automations.slice(0, SHOWN))}
    {automations.length > SHOWN && <>
      <DisclosureBody open={whole} release>{rows(automations.slice(SHOWN))}</DisclosureBody>
      <MoreLine data-motion-key="more" open={whole} onClick={() => setWhole(!whole)}
        label={whole ? t("inbox.widgets.collapse", { ns: "ui" }) : t("inbox.widgets.more", { ns: "ui", n: automations.length - SHOWN })} />
    </>}
    <h4 data-motion-key="runs" data-widget-meta className="mt-2 mb-0.5 font-normal">{t("taskTab.latestRuns")}</h4>
    {latestRuns.length ? <ul className="m-0 list-none p-0">{latestRuns.map(run =>
      <RunLine key={`${run.automationId}:${run.number}`} run={run} name={names.get(run.automationId) ?? run.automationId} active={open === `${run.automationId}:${run.number}`}
        onOpen={() => openInboxAutomationRun(task, run.automationId, run.number)} />)}</ul>
      : <p data-widget-meta data-card-words className="mt-0 pt-1">{t(only ? "taskTab.noRuns" : "runs.empty")}</p>}
  </>;
}

export function AutomationsCardGear() {
  const { t } = useTranslation("automations");
  return <GearButton data-automations-open-screen label={t("openScreen")} onClick={openAutomations} />;
}
