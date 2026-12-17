import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";

export function TurnTag({ n, className }: { n: number; className?: string }) {
  const { t } = useTranslation("reader");
  return (
    <Tag data-turn-tag={n} className={cn("border-turn-tag-line bg-turn-tag-fill min-h-4.5 px-[7px] py-px font-medium tabular-nums narrow:px-1.5", className)}>
      <Icon name="tag" className="size-3 narrow:hidden" aria-hidden="true" />
      <span className="cap-box">{t("turns.tag", { n })}</span>
    </Tag>
  );
}
