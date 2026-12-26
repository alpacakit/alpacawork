import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

/**
 * How a row's words say whether it has been read, wherever rows are listed (list.css says the same of the Task rows):
 * bold in the full ink until it is, and while it stands open; then the regular weight in the second ink. No mark stands beside it.
 */
export const readInk = (lit: boolean) => lit ? "font-semibold text-ink" : "font-normal text-muted";

/** Says to a screen reader what an unread row's weight and ink say. */
export function UnreadWord() {
  const { t } = useTranslation("ui");
  return <span className="sr-only">{t("inbox.unread")} </span>;
}

/**
 * The dot that says something arrived that has not been looked at, for what has no words of its own to say it with:
 * an icon, or a name whose weight and ink already say something else (a tab, a card's heading).
 */
export function NewDot({ className, ...props }: ComponentProps<"span">) {
  return <span {...props} className={cn("inline-block size-1.5 flex-none rounded-full bg-accent", className)} />;
}
