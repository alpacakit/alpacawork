import { useTranslation } from "react-i18next";
import { Icon } from "./icon";

/**
 * Says an AI added what it stands beside on its own judgment, not because the person asked: a snippet's or a check's
 * row. Always there, unlike the dot of one not yet seen. Drawn as the mark of a check made for one task is, the bare
 * icon without a frame, at every width and in every language, so the row keeps its words; one sentence is read out,
 * shown on hover, and said once where the check or snippet is opened (AiAddedNote).
 */
export function AiAddedMark() {
  const { t } = useTranslation("ui");
  return <span data-ai-added className="inline-flex flex-none items-center text-soft" title={t("aiAdded.title")}>
    <Icon name="agent" className="size-3.5" /><span className="sr-only">{t("aiAdded.title")}</span></span>;
}

/** The same said in full, once, where an AI's own snippet or check is opened: a finger has no tooltip. */
export function AiAddedNote({ className }: { className?: string }) {
  const { t } = useTranslation("ui");
  return <p data-ai-added-note className={className}>{t("aiAdded.title")}</p>;
}
