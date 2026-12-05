import { useTranslation } from "react-i18next";
import { Icon } from "./icon";
import { Tag } from "./tag";

/**
 * Says an AI added what it stands beside on its own judgment, not because the person asked: a snippet's or a check's
 * row. Always there, unlike the dot of one not yet seen. Only its icon shows, at every width and in every language, so
 * the row keeps its words; its own words are read out and shown on hover, and the opened check or snippet says them in
 * full (AiAddedNote).
 */
export function AiAddedMark() {
  const { t } = useTranslation("ui");
  return <Tag data-ai-added title={t("aiAdded.title")}>
    <Icon name="agent" className="size-3" /><span className="sr-only">{t("aiAdded.label")}</span></Tag>;
}

/** The same said in full, once, where an AI's own snippet or check is opened: a finger has no tooltip. */
export function AiAddedNote({ className }: { className?: string }) {
  const { t } = useTranslation("ui");
  return <p data-ai-added-note className={className}>{t("aiAdded.title")}</p>;
}
