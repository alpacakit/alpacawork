import { useTranslation } from "react-i18next";
import { ReadFailure } from "@/components/ui/loadable";
import { ApiError } from "@/data/client";

/** Opening an automation validates its data. There are no form fields here to correct. */
export function AutomationReadFailure({ id, error, retry, className }: {
  id: string; error: Error; retry: () => unknown; className?: string;
}) {
  const { t } = useTranslation("automations");
  const invalid = error instanceof ApiError && (error.reason?.kind === "validation_error"
    || (error.code === "invalid_input" && error.issues.length > 0));
  return <ReadFailure size="pane" className={className} what={t("window.failed", { id })} retry={retry}
    error={invalid ? undefined : error} note={invalid ? t("window.invalidData") : undefined} />;
}
