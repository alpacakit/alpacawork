import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Disclosure } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { NewDot } from "@/components/ui/new-mark";

/** The Task's files that are no deliverable, folded under their count: the same in the Files tab and the right column. */
export function OtherFiles({ count, fresh, open, onOpenChange, className, bodyClassName, children }: {
  count: number;
  /** One of them is unread. */
  fresh?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation("reader");
  return <Disclosure data-files-other className={className} count={count} open={open} onOpenChange={onOpenChange}
    rowClassName="group min-h-11 text-sm font-medium text-ink" bodyClassName={bodyClassName}
    summary={<span className="flex min-w-0 items-center gap-2"><Icon name="folder" />{t("files.otherFiles")}{fresh && <NewDot aria-hidden="true" className="group-aria-expanded:hidden" />}</span>}>
    {children}
  </Disclosure>;
}
