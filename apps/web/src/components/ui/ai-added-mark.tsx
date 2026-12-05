import { useTranslation } from "react-i18next";
import { Icon } from "./icon";

/**
 * Says an AI added what it stands beside on its own judgment, not because the person asked: a snippet's or a check's row.
 * Always there, unlike the dot of one not yet seen, and as quiet as a beta mark, since it asks nothing of the person.
 */
export function AiAddedMark() {
  const { t } = useTranslation("ui");
  return <span data-ai-added title={t("aiAdded.title")}
    className="inline-flex flex-none items-center gap-1 rounded-full border border-line px-1.5 text-xs font-normal whitespace-nowrap text-muted">
    <Icon name="agent" className="size-3" />{t("aiAdded.label")}</span>;
}
