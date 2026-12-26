import { useTranslation } from "react-i18next";
import { Tag } from "./tag";

/** Says what it stands beside may still change; quieter than a recommended mark, since it urges nothing. */
export function BetaMark() {
  const { t } = useTranslation("ui");
  return <Tag data-beta-mark title={t("betaNote")}>{t("beta")}</Tag>;
}
