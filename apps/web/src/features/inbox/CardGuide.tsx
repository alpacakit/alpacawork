import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * What a card says while it has nothing to show: a line on what it is for and one on what fills it, and, where the reader
 * can set it up, the button that leads there. A press anywhere on it is the button's.
 */
export function CardGuide({ say, onSetUp }: { say: string; onSetUp?: () => void }) {
  const { t } = useTranslation("ui");
  const id = useId();
  // In a card too narrow for both, the button stands under the words.
  // Browsers find no phrases in Chinese, so there a line ends only after a clause.
  return <div data-card-guide data-card-words className={cn("relative flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-sm", onSetUp && "min-h-[2lh]")}>
    <p id={id} className="m-0 min-w-40 flex-1 text-muted wrap-anywhere [word-break:auto-phrase] [&:lang(zh)]:[word-break:keep-all]">
      {/* Each line is balanced by itself, so none ends in a word alone. */}
      {say.split("\n").map((line) => <span key={line} className="block text-balance">{line}</span>)}
    </p>
    {onSetUp && <Button type="button" variant="outline" size="small" data-card-set-up aria-describedby={id} onClick={onSetUp}
      className="static flex-none before:-inset-x-2 before:-inset-y-1">{t("inbox.widgets.setUp")}</Button>}
  </div>;
}

/** A card's list while it is read. One task's own is read anew for each task and mostly comes to one line, so that is the room it keeps: the cards below stay where they are. */
export const CardWaiting = ({ task, rows }: { task: boolean; rows: number }) => task ? <RegionSkeleton shape="cardLine" /> : <RegionSkeleton shape="rows" rows={rows} />;
