import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { useReaderTask, useWriteDisabled } from "@/data/queries";
import { taskTextInDraft } from "@/features/coordinator/editor/draft";
import { buildDeliverableRestartPrompt, type RestartPartInput } from "./deliverable-restart";

export function DeliverableRestartAction({
  taskId,
  deliverableId,
  deliverableName,
  version,
  latest,
  parts,
  onRestart,
}: {
  taskId: string;
  deliverableId: string;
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
      deliverableId,
      deliverableName,
      version,
      parts,
      labels: {
        heading: (ref, name) => t("deliverable.restartPromptHeading", { ref, name }),
        filesHeading: t("deliverable.restartPromptFiles"),
        exportFolderPlaceholder: t("deliverable.restartExportFolder"),
        boundCommitsHeading: n => t("deliverable.restartPromptBoundCommits", { n }),
        carriedHeading: t("deliverable.restartPromptCarried"),
        carriedFrom: n => t("deliverable.restartPromptCarriedFrom", { n }),
        unrestorableHeading: t("deliverable.restartPromptUnrestorable"),
        basedOnInstruction: ref => t("deliverable.restartPromptBasedOn", { ref }),
        reasonLine: t("deliverable.restartPromptReason"),
      },
    });
    const inserted = taskTextInDraft({ id: taskId, title: task?.title ?? taskId }, prompt);
    if (inserted) onRestart?.();
  };

  return (
    <Button
      variant="quiet"
      data-deliverable-restart={`${deliverableId}@${version}`}
      className="min-h-9 border border-rule bg-lit px-2.5 text-sm font-medium text-ink hover:border-ink hover:bg-hover narrow:min-h-11 narrow:w-full narrow:justify-center"
      onClick={handleRestart}
    >
      <Icon name="reply" className="size-3.5" />
      {t("deliverable.restart")}
    </Button>
  );
}
