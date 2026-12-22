import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { STAGE_TOGGLE } from "./deliverable-look";
import { useReaderTask, useWriteDisabled } from "@/data/queries";
import { taskTextInDraft } from "@/features/coordinator/editor/draft";
import { buildDeliverableRestartPrompt, type RestartPartInput } from "./deliverable-restart";

export function DeliverableRestartAction({
  taskId,
  deliverableName,
  version,
  latest,
  parts,
  onRestart,
}: {
  taskId: string;
  deliverableName: string;
  version: number;
  latest: number | null;
  parts: readonly RestartPartInput[];
  onRestart?: () => void;
}) {
  const { t } = useTranslation("reader");
  const task = useReaderTask(taskId);
  const writeDisabled = useWriteDisabled();

  if (latest === null || version === latest || writeDisabled) return null;

  const handleRestart = () => {
    const prompt = buildDeliverableRestartPrompt({
      deliverableName,
      version,
      parts,
      labels: {
        heading: (name, n) => t("deliverable.restartPromptHeading", { name, n }),
        boundCommitsHeading: n => t("deliverable.restartPromptBoundCommits", { n }),
        carriedHeading: t("deliverable.restartPromptCarried"),
        carriedFrom: n => t("deliverable.restartPromptCarriedFrom", { n }),
        unrestorableHeading: t("deliverable.restartPromptUnrestorable"),
        reasonLine: t("deliverable.restartPromptReason"),
      },
    });
    const inserted = taskTextInDraft({ id: taskId, title: task?.title ?? taskId }, prompt);
    if (inserted) onRestart?.();
  };

  return (
    <Button size="small"
      variant="outline"
      className={cn(STAGE_TOGGLE, "narrow:w-full")}
      onClick={handleRestart}
    >
      <Icon name="reply" className="size-3.5" />
      <span className="cap-box">{t("deliverable.restart")}</span>
    </Button>
  );
}
