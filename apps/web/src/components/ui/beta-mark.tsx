import type * as React from "react";
import { useTranslation } from "react-i18next";

/** A grey label beside a heading for a fact about it; quieter than a recommended mark, since it urges nothing. */
export function QuietMark(props: React.ComponentProps<"span">) {
  return <span {...props} className="rounded-full border border-line px-1.5 text-xs font-normal whitespace-nowrap text-muted" />;
}

/** Says what it stands beside may still change. */
export function BetaMark() {
  const { t } = useTranslation("ui");
  return <QuietMark data-beta-mark>{t("beta")}</QuietMark>;
}
