import { Fragment, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureBody, MoreLine } from "@/components/ui/disclosure";
import { GearButton } from "@/components/ui/gear-button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure, useDimmed } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { TONE } from "@/components/ui/tone";
import { offRow } from "@/domain/automations";
import { formatNoticeTime } from "@/domain/time";
import { CardGuide } from "@/features/inbox/CardGuide";
import { useVisibleTaskTab } from "@/features/inbox/desk-tabs";
import { ScanRow } from "@/features/inbox/ScanRow";
import { openInboxAutomationRun } from "@/features/inbox/state";
import { cn } from "@/lib/utils";
import { automationAttention, isFailing } from "./attention";
import { AutomationMark } from "./AutomationMark";
import { useAutomationsBeside } from "./data";
import { openAutomations } from "./open";
import { ResultMark, resultTitle, saysState, useResultLook } from "./RunResults";
import type { AutomationBeside, LatestResult } from "./results";
import { reasonText } from "./words";

/** How many rows the card lists until it is unfolded. */
const SHOWN = 3;

const NO_RESULTS = { task: "taskTab.noResults", project: "taskTab.noResultsProject", all: "taskTab.noResultsAll" } as const;

type RowProps = Omit<AutomationBeside, "result" | "failed"> & { active: boolean; onOpen: () => void };

/** What an Overview card says of the automations: what each last came to, and under it whose that is. */
export function AutomationsCardBody({ task }: { task: string }) {
  const { t } = useTranslation("automations");
  const [whole, setWhole] = useState(false);
  const { came, linked, scope, waiting, error, retry } = useAutomationsBeside(task), dim = useDimmed(waiting);
  const { value: open } = useVisibleTaskTab(task, ref => ref.kind === "automation" ? ref.automationId : undefined);
  if (!came) return error ? <ReadFailure what={t("list.failed")} error={error} retry={retry} /> : <RegionSkeleton shape="rows" rows={SHOWN} />;
  if (!came.length) return linked ? <CardGuide say={t(NO_RESULTS[scope])} /> : scope !== "all" ? <CardGuide say={t(scope === "task" ? "taskTab.empty" : "taskTab.emptyProject")} />
    : <CardGuide say={t("inbox.widgets.guide.automations", { ns: "ui" })} onSetUp={openAutomations} />;
  const rows = (shown: readonly AutomationBeside[]) => <ul className="m-0 list-none p-0">{shown.map(({ automation, result, working }) => {
    const row: RowProps = { automation, working, active: open === automation.id, onOpen: () => openInboxAutomationRun(task, automation.id) };
    return <li key={automation.id} data-automation-row={automation.id} data-motion-key={automation.id} data-motion-row="" {...offRow(automation, row.active)} className="flex">
      {isFailing(automation) ? <FailingRow {...row} result={result} /> : <ResultRow {...row} result={result!} />}
    </li>;
  })}</ul>;
  const hidden = came.slice(SHOWN), n = hidden.length, failed = hidden.filter(row => row.failed).length;
  return <div className={dim}>
    {rows(came.slice(0, SHOWN))}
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

type Word = { word: string; tone?: string };

/** What came of it is the headline. Under it stand the states, each in its colour, then whose it is: what does not fit is cut at the end. */
function CameRow({ automation, active, onOpen, mark, title, at, tags, words }: Omit<RowProps, "working"> & {
  mark: ReactNode; title: string; at: string; tags: ReactNode; words: readonly (Word | false)[];
}) {
  return <ScanRow className="flex-1" active={active} onOpen={onOpen} title={title} hint={title} mark={mark} end={<Time at={at} />}
    second={<span className="flex min-w-0 items-center gap-1.5">{tags}<span className="min-w-0 truncate">
      {words.map(said => said && <Fragment key={said.word}><span data-result-state className={cn("me-2", said.tone && "font-medium", said.tone)}>{said.word}</span>{" "}</Fragment>)}
      <span data-automation-name dir="auto">{automation.name}</span>
    </span></span>} />;
}

/** One that failed and still asks for a look, though it is at work again. */
function FailingRow({ automation, result, working, ...row }: RowProps & { result?: LatestResult }) {
  const { t } = useTranslation("automations");
  const attention = automationAttention(automation)!, { display } = attention, run = "run" in attention ? attention.run : undefined;
  const failed = result?.outcome === "failed" ? result : null;
  return <CameRow {...row} automation={automation} at={failed?.run.at ?? attention.at}
    title={(failed ? resultTitle(t, failed) : run && reasonText(t, run)) || t("reason" in display ? display.reason : "runs.reason.other")}
    mark={<Icon name={display.icon} className="size-4 text-error" />} tags={<AutomationMark automation={automation} attention={automation.enabled ? null : attention} />}
    words={[{ word: t(display.label), tone: TONE.error }, working && { word: t("ui:state.doing"), tone: TONE.working }]} />;
}

function ResultRow({ automation, result, working, ...row }: RowProps & { result: LatestResult }) {
  const { t } = useTranslation("automations");
  const look = useResultLook(result);
  return <CameRow {...row} automation={automation} at={result.run.at} title={resultTitle(t, result)}
    mark={<ResultMark look={look} />} tags={<AutomationMark automation={automation} />}
    words={[result.run.kind === "trial" && { word: t("origin.trial") }, saysState(look, result) && { word: look.word, tone: TONE[look.tone] },
      working && !look.working && { word: t("ui:state.doing"), tone: TONE.working }]} />;
}

export function AutomationsCardGear() {
  const { t } = useTranslation("automations");
  return <GearButton data-automations-open-screen label={t("openScreen")} onClick={openAutomations} />;
}
