import type { TFunction } from "i18next";
import type { CatalogCheck } from "@alpacawork/contract";

export function CheckVerification({ check, t }: {
  check: Pick<CatalogCheck, "how" | "howText" | "command">;
  t: TFunction<"reader">;
}) {
  return <div className="flex min-w-0 flex-col text-ink">
    <span>{t(`turns.checklist.how.${check.how}`)}</span>
    {check.howText && <span className="whitespace-pre-wrap wrap-anywhere">{check.howText}</span>}
    {check.command && <code className="font-mono whitespace-pre-wrap wrap-anywhere">{check.command}</code>}
  </div>;
}
