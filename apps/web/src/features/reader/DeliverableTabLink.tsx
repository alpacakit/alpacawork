import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { iconForFile } from "../inbox/side-preview";

export function DeliverableTabLink({ id, title, detail, file, className, onOpen }: {
  id: string; title: string; detail?: string; file?: string | null; className?: string; onOpen: () => void;
}) {
  const { t } = useTranslation("reader");
  return <button type="button" data-deliverable-shown={id} onClick={onOpen}
    className={cn("@container/deliverable-shown flex w-full min-w-0 cursor-pointer items-center gap-(--inbox-sp-2) rounded-(--inbox-r-md) border border-line bg-lit px-(--inbox-sp-3) py-(--inbox-sp-2) text-left hover:bg-hover", className)}>
    <Icon name={file ? iconForFile(file) : "file"} className="size-(--inbox-list-icon) flex-none text-muted" />
    <span className="flex min-w-0 flex-1 items-center gap-(--inbox-sp-2)">
      <span className="min-w-0 cap-truncate text-sm font-medium text-ink">{title}</span>
      {detail && <span data-deliverable-shown-detail="" className={cn("min-w-0 cap-truncate text-xs text-muted @max-[30rem]/deliverable-shown:hidden", file && "font-mono")}>{detail}</span>}
    </span>
    <span className="shrink-0 cap-box text-xs font-medium text-muted">{t("deliverable.shownInTab")}</span>
  </button>;
}
