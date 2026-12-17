import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";

export function TurnTag({ n, className }: { n: number; className?: string }) {
  const { t } = useTranslation("reader");
  return (
    <Tag data-turn-tag={n} className={cn("border-turn-tag-line bg-turn-tag-fill px-[7px] py-[3px] font-medium tabular-nums narrow:px-1.5", className)}>
      {/* The capitals set the badge height. The icon is centered in that space at every width. */}
      <span className="flex h-0 items-center narrow:hidden" aria-hidden="true"><Icon name="tag" className="size-3" /></span>
      <span className="cap-box self-baseline">{t("turns.tag", { n })}</span>
    </Tag>
  );
}
