import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Tag } from "@/components/ui/tag";
import { formatLogTime } from "@/domain/time";
import { cn } from "@/lib/utils";
import { AutomationMark, LIST_ROW, ROW_COVER } from "./AutomationMark";
import { AutomationToggle } from "./AutomationToggle";
import { describeAutomation } from "./filters";
import { useFocusBeforeOn } from "./open";
import { RunMark } from "./RunParts";
import type { ListedAutomation, Run } from "./shape";
import { runWords } from "./words";

/** An automation listed beside a task: its name over what starts it, and whether it is on, which `switched` lets be changed. */
export function AutomationLine({ automation, switched, active, onOpen }: {
  automation: ListedAutomation; switched?: boolean; active?: boolean; onOpen: () => void;
}) {
  const { t } = useTranslation("automations");
  const about = useId();
  return <li data-automation-row={automation.id} data-motion-key={automation.id} data-motion-row="" aria-current={active || undefined}
    className={cn(LIST_ROW, "flex items-center gap-2 py-1.5 before:hidden hover:bg-hover aria-[current=true]:bg-tint")}>
    <div className="min-w-0 flex-1">
      <button type="button" aria-describedby={about} onClick={onOpen} title={automation.name}
        className={cn("block max-w-full truncate text-start text-sm font-medium", ROW_COVER, automation.enabled ? "text-ink" : "text-muted")}>{automation.name}</button>
      <div id={about} className="truncate text-xs text-muted">{describeAutomation(t, automation).label}</div>
    </div>
    <AutomationMark automation={automation} listed={switched} />
    {switched && <div className="relative z-1 flex w-8 flex-none justify-end"><AutomationToggle automation={automation} variant="row"
      onNeedSetup={() => { onOpen(); useFocusBeforeOn.setState(automation.id, true); }} /></div>}
  </li>;
}

/** A run listed beside a task: how it went, what it did and when; `name` says whose run it is where several automations' stand together. */
export function RunLine({ run, name, active, onOpen }: { run: Run; name?: string; active?: boolean; onOpen: () => void }) {
  const { t, i18n } = useTranslation("automations");
  const about = useId(), words = runWords(t, run);
  return <li data-automation-run={`${run.automationId}:${run.number}`} data-motion-key={`${run.automationId}:${run.number}`} aria-current={active || undefined}
    className={cn(LIST_ROW, "flex min-h-7 items-center gap-2 py-1 before:hidden hover:bg-hover narrow:min-h-11 aria-[current=true]:bg-tint")}>
    <RunMark run={run} />
    <div className="min-w-0 flex-1">
      <button type="button" aria-describedby={name && about} onClick={onOpen} title={words}
        className={cn("block max-w-full truncate text-start text-sm", ROW_COVER, run.state === "failed" ? "text-error" : run.state === "skipped" ? "text-muted" : "text-ink")}>{words}</button>
      {name && <div id={about} className="truncate text-xs text-muted">{name}</div>}
    </div>
    {run.kind === "trial" && <Tag data-automation-trial>{t("origin.trial")}</Tag>}
    <time dateTime={run.at} className="flex-none text-xs text-soft tabular-nums">{formatLogTime(run.at, i18n.language)}</time>
  </li>;
}
