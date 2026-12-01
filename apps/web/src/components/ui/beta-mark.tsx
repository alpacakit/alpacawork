import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

/**
 * Says what it stands beside may still change; quieter than a recommended mark, since it urges nothing.
 * `short` writes it as one bare letter on a phone, for a row with no room for the word there; it is read out as the word.
 */
export function BetaMark({ short = false, className }: { short?: boolean; className?: string }) {
  const { t } = useTranslation("ui");
  return <span data-beta-mark className={cn("rounded-full border border-line px-1.5 text-xs font-normal whitespace-nowrap text-muted", short && "narrow:border-0 narrow:px-0", className)}>
    {short && <span aria-hidden className="hidden narrow:inline">{t("betaShort")}</span>}
    <span className={short ? "narrow:sr-only" : undefined}>{t("beta")}</span>
  </span>;
}
