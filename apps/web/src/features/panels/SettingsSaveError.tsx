import { useCheckShownHere } from "@/data/write-intent";
import type { FieldValues } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { FormError, type ServerForm } from "@/features/forms/server-form";

/** The editor offers one recovery action for the outcome of its last save. */
export function SettingsSaveError<T extends FieldValues>({ checkKey, form, reread, rereadLabel, unconfirmed, unproven, disabled }: {
  checkKey?: string; form: ServerForm<T>; reread: () => Promise<void>; rereadLabel?: string;
  unconfirmed: boolean; unproven: boolean; disabled?: boolean;
}) {
  useCheckShownHere(checkKey, unconfirmed);
  const { t } = useTranslation("panels");
  return <FormError form={form} onReread={unproven ? undefined : reread} disabled={disabled}
    rereadLabel={unconfirmed ? t("settings.server.checkSave") : rereadLabel ?? t("settings.server.reload")}
    checkRequired={unconfirmed} checkMessage={unconfirmed ? t(unproven ? "settings.server.saveUnproven" : "settings.server.saveUnconfirmed") : undefined} />;
}
