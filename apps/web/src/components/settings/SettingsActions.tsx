import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FieldHint } from "@/components/ui/field";
import { useOfflineShown } from "@/data/reach";

/**
 * A settings editor's actions sit outside the fields' scroll area, on both widths. `status` says beside them how the
 * draft stands, or what to correct before it can be saved; out of reach, that nothing can be until it is back.
 */
export function SettingsActions({ status, issues, children }: {
  status: ReactNode;
  issues?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation("panels");
  const offline = useOfflineShown();
  return <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
    {issues && <div className="max-h-[23dvh] w-full space-y-2 overflow-y-auto">{issues}</div>}
    <FieldHint role="status" className="my-0 min-w-0 flex-1 basis-28">{offline ? t("settings.status.offline") : status}</FieldHint>
    <div className="ms-auto flex max-w-full flex-wrap justify-end gap-2">{children}</div>
  </div>;
}
