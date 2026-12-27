import { useState } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureBody, MoreLine } from "@/components/ui/disclosure";
import { GearButton } from "@/components/ui/gear-button";
import { ReadFailure, useDimmed } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { CardGuide } from "@/features/inbox/CardGuide";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { AutomationLine } from "./BesideRows";
import { isFailing } from "./attention";
import { useAutomationNames, useAutomationsBeside, useResultsBeside } from "./data";
import { openAutomations } from "./open";
import { LatestResults, resultView } from "./RunResults";

/** How many automations the card lists until it is unfolded, and how many of the latest results. */
const SHOWN = 3;

/** What an Overview card says of the automations: those that failed and the ones that ran last, then what their runs last came to. */
export function AutomationsCardBody({ task }: { task: string }) {
  const { t } = useTranslation("automations");
  const names = useAutomationNames();
  const [whole, setWhole] = useState(false);
  const { automations, scope, waiting, error, retry } = useAutomationsBeside(task), results = useResultsBeside(task), dim = useDimmed(waiting);
  const { value: open } = useVisibleTaskTab(task, ref => ref.kind === "automation" ? `${ref.automationId}:${ref.runs ?? ref.run ?? ""}` : undefined);
  if (!automations || !results.days) return error ?? results.error ? <ReadFailure what={t("list.failed")} error={error ?? results.error} retry={() => Promise.all([retry(), results.refetch()])} /> : <RegionSkeleton shape="rows" rows={6} />;
  if (!automations.length) return scope !== "all" ? <CardGuide say={t(scope === "task" ? "taskTab.empty" : "taskTab.emptyProject")} />
    : <CardGuide say={t("inbox.widgets.guide.automations", { ns: "ui" })} onSetUp={openAutomations} />;
  const rows = (shown: typeof automations) => <ul className="m-0 list-none p-0">{shown.map(automation =>
    <AutomationLine key={automation.id} automation={automation} active={open === `${automation.id}:`} onOpen={() => openInboxAutomationRun(task, automation.id)} />)}</ul>;
  const hidden = automations.slice(SHOWN), n = hidden.length, failed = hidden.filter(isFailing).length;
  const latest = results.days.flatMap(day => day.rows).slice(0, SHOWN);
  return <div className={dim}>
    {rows(automations.slice(0, SHOWN))}
    {n > 0 && <>
      <DisclosureBody open={whole} release>{rows(hidden)}</DisclosureBody>
      <MoreLine data-motion-key="more" open={whole} onClick={() => setWhole(!whole)}
        label={whole ? t("inbox.widgets.collapse", { ns: "ui" }) : failed ? t("taskTab.moreFailed", { n, failed }) : t("inbox.widgets.more", { ns: "ui", n })} />
    </>}
    <h4 data-motion-key="runs" className="on-words mt-4 mb-1 text-sm font-medium text-ink">{t("taskTab.latestRuns")}</h4>
    {latest.length ? <LatestResults results={latest} names={names} isActive={each => each.runs.some(([number]) => open === `${each.automationId}:${number}`)}
      onOpen={each => openInboxAutomationRun(task, each.automationId, resultView(each))} />
      : <p data-widget-meta data-card-words>{t(scope === "task" ? "taskTab.noRuns" : scope === "project" ? "taskTab.noRunsProject" : "runs.empty")}</p>}
  </div>;
}

export function AutomationsCardGear() {
  const { t } = useTranslation("automations");
  return <GearButton data-automations-open-screen label={t("openScreen")} onClick={openAutomations} />;
}
