import { useTranslation } from "react-i18next";
import type { z } from "zod";
import type { deliverableFrame } from "@alpacawork/contract";
import { cn } from "@/lib/utils";
import { duration } from "../analysis/format";

type FrameRun = z.infer<typeof deliverableFrame>["run"];

/**
 * Shared production metadata block (model, effort, elapsed time, tokens, or manual/import source)
 * used by both DeliverableStage and DeliverableFrame.
 */
export function ProductionMeta({
  run,
  source,
  tokens,
  className,
}: {
  run: FrameRun;
  source: string;
  tokens: number | null;
  className?: string;
}) {
  const { t, i18n } = useTranslation("reader");
  const sourceText =
    source === "import"
      ? t("deliverable.import")
      : source === "person"
        ? t("deliverable.person")
        : "—";

  return (
    <div
      data-production-meta=""
      className={cn(
        "rounded-(--inbox-r-md) border border-line bg-(--inbox-fill) px-(--inbox-sp-3) py-(--inbox-sp-2) text-xs text-soft",
        className,
      )}
    >
      {run ? (
        <dl className="m-0 flex flex-wrap gap-x-(--inbox-sp-5) gap-y-(--inbox-sp-1)">
          <div className="flex items-baseline gap-(--inbox-sp-1)">
            <dt className="text-muted">{t("deliverable.model")}</dt>
            <dd className="m-0 font-mono text-ink">{run.observedModel ?? run.launch.modelId ?? "—"}</dd>
          </div>
          <div className="flex items-baseline gap-(--inbox-sp-1)">
            <dt className="text-muted">{t("deliverable.effort")}</dt>
            <dd className="m-0 font-mono text-ink">{run.launch.effort ?? "—"}</dd>
          </div>
          <div className="flex items-baseline gap-(--inbox-sp-1)">
            <dt className="text-muted">{t("deliverable.elapsed")}</dt>
            <dd className="m-0 tabular-nums text-ink">
              {run.started_at && run.ended_at
                ? duration(Date.parse(run.ended_at) - Date.parse(run.started_at))
                : "—"}
            </dd>
          </div>
          <div className="flex items-baseline gap-(--inbox-sp-1)">
            <dt className="text-muted">{t("deliverable.tokens")}</dt>
            <dd className="m-0 tabular-nums text-ink">{tokens?.toLocaleString(i18n.language) ?? "—"}</dd>
          </div>
        </dl>
      ) : (
        <span>{sourceText}</span>
      )}
    </div>
  );
}
