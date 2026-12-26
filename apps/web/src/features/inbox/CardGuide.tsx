import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * What a card says while it has nothing to show: a line on what it is for and one on what fills it, and, where the reader
 * can set it up, the button that leads there. A press anywhere on it is the button's. `inTwoLines`: it takes turns with
 * two lines of words, so the button stays beside short words in a narrower card too.
 */
export function CardGuide({ say, onSetUp, inTwoLines }: { say: string; onSetUp?: () => void; inTwoLines?: boolean }) {
  const { t } = useTranslation("ui");
  const id = useId();
  // In a card too narrow for both, the button stands under the words.
  // Browsers find no phrases in Chinese, so there a line ends only after a clause.
  return <div data-card-guide data-card-words className={cn("relative flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-sm", onSetUp && "min-h-[2lh]")}>
    <p id={id} className={cn("m-0 flex-1 text-muted wrap-anywhere [word-break:auto-phrase] [&:lang(zh)]:[word-break:keep-all]", inTwoLines ? "min-w-36" : "min-w-40")}>
      {/* Each line is balanced by itself, so none ends in a word alone. */}
      {say.split("\n").map((line) => <span key={line} className="block text-balance">{line}</span>)}
    </p>
    {onSetUp && <Button type="button" variant="outline" size="small" data-card-set-up aria-describedby={id} onClick={onSetUp}
      className="static flex-none before:-inset-x-2 before:-inset-y-1">{t("inbox.widgets.setUp")}</Button>}
  </div>;
}
