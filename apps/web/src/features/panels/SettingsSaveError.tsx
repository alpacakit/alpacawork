import type { FieldValues } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { FormError, type ServerForm } from "@/features/forms/server-form";

/** The editor offers one recovery action for the outcome of its last save. */
export function SettingsSaveError<T extends FieldValues>({ form, reread, rereadLabel, unconfirmed, unproven, disabled }: {
  form: ServerForm<T>; reread: () => Promise<void>; rereadLabel?: string;
  unconfirmed: boolean; unproven: boolean; disabled?: boolean;
}) {
  const { t } = useTranslation("panels");
  return <FormError form={form} onReread={unproven ? undefined : reread} disabled={disabled}
    rereadLabel={unconfirmed ? t("settings.server.checkSave") : rereadLabel ?? t("settings.server.reload")}
    checkRequired={unconfirmed} checkMessage={unconfirmed ? t(unproven ? "settings.server.saveUnproven" : "settings.server.saveUnconfirmed") : undefined} />;
}
