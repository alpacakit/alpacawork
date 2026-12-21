import { useId } from "react";
import { useTranslation } from "react-i18next";
import { FieldHint } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** The longest change reason the server accepts, counted before trimming. */
export const CHANGE_REASON_MAX_LENGTH = 1000;

/** A change reason as the server stores it: surrounding whitespace is not part of the reason. */
export const changeReasonText = (value: string) => value.trim();

/**
 * The one change reason field used wherever a settings change is confirmed. The confirm button stays disabled
 * until a non-blank reason is entered; the field says the same while it is empty.
 */
export function ChangeReasonField({
  value,
  onChange,
  disabled = false,
  id,
  label,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  id?: string;
  /** Replaces the common label, for example with a row name in a batch. */
  label?: string;
  className?: string;
}) {
  const { t } = useTranslation("changes");
  const generated = useId();
  const fieldId = id ?? generated;
  const hintId = `${fieldId}-hint`;
  const empty = changeReasonText(value) === "";
  return (
    <div data-change-reason-field className={cn("flex min-w-0 flex-col gap-1", className)}>
      <label htmlFor={fieldId} className="text-sm text-muted">
        {label ?? t("reason.label")}
      </label>
      <Input
        id={fieldId}
        data-change-reason-input
        value={value}
        disabled={disabled}
        required
        maxLength={CHANGE_REASON_MAX_LENGTH}
        placeholder={t("reason.placeholder")}
        aria-describedby={empty ? hintId : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {empty && (
        <FieldHint id={hintId} data-change-reason-required className="m-0">
          {t("reason.required")}
        </FieldHint>
      )}
    </div>
  );
}
