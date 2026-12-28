import { useState } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureBody, MoreLine } from "@/components/ui/disclosure";
import { GearButton } from "@/components/ui/gear-button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure, useDimmed } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TONE } from "@/components/ui/tone";
import { formatNoticeTime } from "@/domain/time";
import { CardGuide } from "@/features/inbox/CardGuide";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { ScanRow } from "@/features/inbox/ScanRow";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { cn } from "@/lib/utils";
import { automationAttention, isFailing } from "./attention";
import { AutomationMark } from "./AutomationMark";
import { useAutomationsBeside } from "./data";
import { describeAutomation } from "./filters";
import { openAutomations } from "./open";
import { ResultMark, resultTitle, saysState, useResultLook } from "./RunResults";
import type { AutomationBeside, Result } from "./results";
import type { ListedAutomation } from "./shape";
import { outcomeWord } from "./words";

/** How many automations the card lists until it is unfolded. */
const SHOWN = 3;

type RowProps = { automation: ListedAutomation; active: boolean; onOpen: () => void };

/** What an Overview card says of the automations: one row each, what it last came to under its name. */
export function AutomationsCardBody({ task }: { task: string }) {
  const { t } = useTranslation("automations");
  const [whole, setWhole] = useState(false);
  const { automations, scope, waiting, error, retry } = useAutomationsBeside(task), dim = useDimmed(waiting);
  const { value: open } = useVisibleTaskTab(task, ref => ref.kind === "automation" ? ref.automationId : undefined);
  if (!automations) return error ? <ReadFailure what={t("list.failed")} error={error} retry={retry} /> : <RegionSkeleton shape="rows" rows={SHOWN} />;
  if (!automations.length) return scope !== "all" ? <CardGuide say={t(scope === "task" ? "taskTab.empty" : "taskTab.emptyProject")} />
    : <CardGuide say={t("inbox.widgets.guide.automations", { ns: "ui" })} onSetUp={openAutomations} />;
  const rows = (shown: readonly AutomationBeside[]) => <ul className="m-0 list-none p-0">{shown.map(({ automation, result }) => {
    const row: RowProps = { automation, active: open === automation.id, onOpen: () => openInboxAutomationRun(task, automation.id) };
    return <li key={automation.id} data-automation-row={automation.id} data-motion-key={automation.id} data-motion-row="" className="flex">
      {isFailing(automation) ? <FailingRow {...row} result={result} /> : result ? <ResultRow {...row} result={result} /> : <UnrunRow {...row} />}
    </li>;
  })}</ul>;
  const hidden = automations.slice(SHOWN), n = hidden.length, failed = hidden.filter(({ automation }) => isFailing(automation)).length;
  return <div className={dim}>
    {rows(automations.slice(0, SHOWN))}
    {n > 0 && <>
      <DisclosureBody open={whole} release>{rows(hidden)}</DisclosureBody>
      <MoreLine data-motion-key="more" open={whole} onClick={() => setWhole(!whole)}
        label={whole ? t("inbox.widgets.collapse", { ns: "ui" }) : failed ? t("taskTab.moreFailed", { n, failed }) : t("inbox.widgets.more", { ns: "ui", n })} />
    </>}
  </div>;
}

function Time({ at }: { at: string }) {
  const { i18n } = useTranslation();
  return <time data-widget-meta dateTime={at} className="flex-none tabular-nums">{formatNoticeTime(at, i18n.language)}</time>;
}

/** Its state first, in its colour, as what does not fit is cut at the end. */
function Said({ word, tone, children }: { word?: string | false; tone: string; children?: string }) {
  return <>{word && <span data-result-state className={cn("font-medium", tone, children && "me-2")}>{word}</span>}{word && children && " "}{children && <span dir="auto">{children}</span>}</>;
}

/** One that failed and still asks for a look, whatever it came to since; why, where the failure is what it last came to. */
function FailingRow({ automation, result, active, onOpen }: RowProps & { result?: Result }) {
  const { t } = useTranslation("automations");
  const attention = automationAttention(automation)!, failed = result?.outcome === "failed" ? result : null;
  return <ScanRow className="flex-1" active={active} onOpen={onOpen} title={automation.name} hint={automation.name}
    mark={<Icon name={attention.display.icon} className="size-4 text-error" />}
    end={<><AutomationMark automation={automation} attention={automation.enabled ? null : attention} /><Time at={failed?.run.at ?? attention.at} /></>}
    second={<Said word={t(attention.display.label)} tone="text-error">{failed && resultTitle(t, failed) !== outcomeWord(t, failed.run) ? resultTitle(t, failed) : undefined}</Said>} />;
}

function ResultRow({ automation, result, active, onOpen }: RowProps & { result: Result }) {
  const { t } = useTranslation("automations");
  const look = useResultLook(result), state = saysState(look, result) && look.word, title = resultTitle(t, result);
  return <ScanRow className="flex-1" active={active} onOpen={onOpen} title={automation.name} hint={automation.name}
    mark={<ResultMark look={look} />} end={<><AutomationMark automation={automation} /><Time at={result.run.at} /></>}
    second={<Said word={state} tone={TONE[look.tone]}>{state && title === outcomeWord(t, result.run) ? undefined : title}</Said>} />;
}

/** One that never ran here says what starts it. */
function UnrunRow({ automation, active, onOpen }: RowProps) {
  const { t } = useTranslation("automations");
  return <ScanRow className="flex-1" active={active} onOpen={onOpen} title={automation.name} hint={automation.name}
    mark={<Icon name="automation" className="size-4 text-soft" />} end={<AutomationMark automation={automation} />} second={describeAutomation(t, automation).label} />;
}

export function AutomationsCardGear() {
  const { t } = useTranslation("automations");
  return <GearButton data-automations-open-screen label={t("openScreen")} onClick={openAutomations} />;
}
