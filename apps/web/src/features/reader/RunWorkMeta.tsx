import type { RunWorkSummary } from "@alpacawork/contract";
import { ConversationMark } from "@/components/ui/conversation-mark";
import { TextMark } from "@/components/ui/text-mark";
import { runModelLabel } from "@/domain/agent-label";
import { tokenText } from "@/domain/tokens";
import { AgentLabel } from "@/features/people/AgentLabel";
import { cn } from "@/lib/utils";
import { useTurnWords } from "./turns/turn-words";

export const RUN_WORK_COLUMNS = "grid-cols-[--spacing(22)_minmax(0,1fr)] gap-x-3 gap-y-1.5 narrow:grid-cols-[--spacing(22)_minmax(0,1fr)]";

/** `timeNote`: what the work time also holds, said beside it. */
export function RunWorkMetaRows({ run, timeNote }: { run: RunWorkSummary; timeNote?: string }) {
  const { t, length } = useTurnWords();
  const working = run.endedAt === null;
  const elapsed = run.endedAt && run.startedAt ? Date.parse(run.endedAt) - Date.parse(run.startedAt) : NaN;
  const time = Number.isFinite(elapsed) ? length(Math.max(0, elapsed)) : null;
  const tokens = run.tokens === null ? null : tokenText(run.tokens);
  const { startedNew, compactions } = run.conversation ?? { startedNew: false, compactions: 0 };
  const hasChanges = startedNew || compactions > 0;
  const missing = t(working ? "workMeta.working" : "workMeta.notRecorded");

  return <>
    <dt>{t("workMeta.agent")}</dt>
    <dd className="min-w-0 text-ink"><AgentLabel data-run-work-agent="" label={runModelLabel(run)} agent={run.agent} /></dd>
    <dt>{t("workMeta.workTime")}</dt>
    <dd className={cn("tabular-nums", time === null ? "text-muted" : "text-ink")}>{time ?? missing}{timeNote && time !== null && <span className="ms-2 whitespace-nowrap text-xs text-soft">{timeNote}</span>}</dd>
    <dt>{t("workMeta.tokens")}</dt>
    <dd className={cn("tabular-nums", working || tokens === null ? "text-muted" : "text-ink")}>{working ? missing : tokens ?? missing}</dd>
    <dt>{t("workMeta.conversation")}</dt>
    <dd className={cn("min-w-0", hasChanges ? "flex flex-col gap-1 text-ink" : "text-muted")}>
      {hasChanges ? <>
        {startedNew && <span className="flex min-w-0 items-baseline gap-1.5">
          <TextMark><ConversationMark kind="new" className="size-3.5" /></TextMark>
          <span className="min-w-0">{t("workMeta.conversationNew")}</span>
        </span>}
        {compactions > 0 && <span className="flex min-w-0 items-baseline gap-1.5">
          <TextMark><ConversationMark kind="compacted" className="size-3.5" /></TextMark>
          <span className="min-w-0">{t("turns.flow.compactionCount", { count: compactions })}</span>
        </span>}
      </> : t(run.conversation === null ? "workMeta.notRecorded" : working ? "workMeta.working" : "workMeta.conversationNone")}
    </dd>
  </>;
}
