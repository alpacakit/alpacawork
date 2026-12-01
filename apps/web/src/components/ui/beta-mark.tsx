import { useTranslation } from "react-i18next";

/**
 * Says what it stands beside may still change; quieter than a recommended mark, since it urges nothing.
 * `letter` writes it as one bare letter, raised in the room at the end of the (positioned) tab it stands in, so a full
 * row of tabs gets no wider; it is read out as the word.
 */
export function BetaMark({ letter = false }: { letter?: boolean }) {
  const { t } = useTranslation("ui");
  if (letter) return <span data-beta-mark className="absolute top-0 right-px text-xs font-normal text-muted">
    <span aria-hidden>{t("betaLetter")}</span><span className="sr-only">{t("beta")}</span>
  </span>;
  return <span data-beta-mark className="rounded-full border border-line px-1.5 text-xs font-normal whitespace-nowrap text-muted">{t("beta")}</span>;
}
