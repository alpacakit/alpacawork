import { useTranslation } from "react-i18next";
import type { RunWorkSummary } from "@alpacawork/contract";
import { SummaryGrid } from "@/components/ui/summary-grid";
import { cn } from "@/lib/utils";
import { RUN_WORK_COLUMNS, RunWorkMetaRows } from "./RunWorkMeta";
import { TurnWordsScope } from "./turns/task-facts";

/** Work recorded for the version open in the deliverable stage. */
export function ProductionMeta({
  run,
  source,
  className,
}: {
  run: RunWorkSummary | null;
  source: string;
  className?: string;
}) {
  const { t } = useTranslation("reader");
  const sourceText = source === "import" ? t("deliverable.import") : source === "person" ? t("deliverable.person") : "—";

  return (
    <div
      data-production-meta=""
      className={cn(
        "rounded-(--inbox-r-md) border border-line bg-(--inbox-fill) px-(--inbox-sp-3) py-(--inbox-sp-2) text-sm text-soft",
        className,
      )}
    >
      {run ? (
        <TurnWordsScope>
          <SummaryGrid className={cn("my-0", RUN_WORK_COLUMNS)}>
            <RunWorkMetaRows run={run} />
          </SummaryGrid>
        </TurnWordsScope>
      ) : <span>{sourceText}</span>}
    </div>
  );
}
