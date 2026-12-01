import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

/**
 * Says what it stands beside may still change; quieter than a recommended mark, since it urges nothing.
 * `short` writes it on a phone as one bare letter, raised in the room at the end of the (positioned) tab it stands in, so
 * a full row gets no wider; it is read out as the word.
 */
export function BetaMark({ short = false }: { short?: boolean }) {
  const { t } = useTranslation("ui");
  return <span data-beta-mark className={cn("rounded-full border border-line px-1.5 text-xs font-normal whitespace-nowrap text-muted", short && "narrow:absolute narrow:top-0 narrow:right-px narrow:border-0 narrow:px-0")}>
    {short && <span aria-hidden className="hidden narrow:inline">{t("betaShort")}</span>}
    <span className={short ? "narrow:sr-only" : undefined}>{t("beta")}</span>
  </span>;
}
