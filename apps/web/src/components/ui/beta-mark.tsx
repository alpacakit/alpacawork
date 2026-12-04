import { useTranslation } from "react-i18next";

/** Says what it stands beside may still change; quieter than a recommended mark, since it urges nothing. */
export function BetaMark() {
  const { t } = useTranslation("ui");
  return <span data-beta-mark className="rounded-full border border-line px-1.5 text-xs font-normal whitespace-nowrap text-muted">{t("beta")}</span>;
}
