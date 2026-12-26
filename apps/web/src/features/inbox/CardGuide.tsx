import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * What a card says while it has nothing to show: in one sentence what it is for, and, where the reader can set it up,
 * the button that leads there. A press anywhere on it is the button's.
 */
export function CardGuide({ say, onSetUp }: { say: string; onSetUp?: () => void }) {
  const { t } = useTranslation("ui");
  const id = useId();
  // With its button it takes two lines, as the policy's words do, so choosing between a written one and an empty one moves nothing.
  return <div data-card-guide className={cn("relative flex w-full items-center gap-3 text-sm", onSetUp && "min-h-[2lh]")}>
    <p id={id} className="m-0 min-w-0 flex-1 text-muted wrap-anywhere [word-break:auto-phrase]">{say}</p>
    {onSetUp && <Button type="button" variant="outline" size="small" data-card-set-up aria-describedby={id} onClick={onSetUp}
      className="static flex-none before:-inset-x-2 before:-inset-y-1">{t("inbox.widgets.setUp")}</Button>}
  </div>;
}
