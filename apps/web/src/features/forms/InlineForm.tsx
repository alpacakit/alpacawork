import { useContext, useRef, type ComponentProps, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { isComposingKey, isComposingTarget } from "@/components/ui/composing";
import { FieldError } from "@/components/ui/field";
import { DismissableSurface } from "@/components/ui/surface-scrim";
import { useWriteDisabled } from "@/data/queries";
import { useSteadySend } from "@/data/send-wait";
import { continuesInputSession } from "@/state/open-input";
import { OpeningForm, focusOpeningForm, useOpeningFocus } from "@/lib/opening-focus";
import { cn } from "@/lib/utils";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";

const INPUT_SECTION = "mx-3 mt-2 flex-none rounded-box border border-line bg-surface p-2 narrow:mx-2";

/**
 * The ground of an in-place form section under the reader's head (who is responsible, the parent).
 * Uses the shared Radix `DismissableLayer` owner (`DismissableSurface`) for outside-press dismissal so every surface
 * and in-place form closes through one path; display controls of the same task continue the session.
 */
export function InputSection({
  onDismiss,
  className,
  children,
  ...props
}: ComponentProps<"div"> & { onDismiss: () => void }) {
  return (
    <DismissableSurface
      {...props}
      onDismiss={onDismiss}
      allowOutside={(target) => target instanceof Element && continuesInputSession(target)}
      className={cn(INPUT_SECTION, className)}
    >
      {children}
    </DismissableSurface>
  );
}

/** Shared editing surface and actions. Outside-press dismissal belongs to the enclosing surface (`Popup` or `InputSection`). Enter alone never submits; ⌘/Ctrl+Enter does. */
export function InlineForm({
  submitLabel, error, pending, disabled = false, blocked = false, written, note, onSubmit, onCancel,
  children,
}: {
  submitLabel: string; error: string | undefined; pending: boolean; disabled?: boolean;
  /** What it is sent to cannot take it for now: usually a moment, so the submit looks usable and keeps its press (useSteadySend). */
  blocked?: boolean;
  /** What is written in it, compared by value: a kept press sends that and nothing written after it. */
  written: () => unknown;
  note?: ReactNode; onSubmit: () => void; onCancel?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation("forms");
  const waits = useWriteDisabled() || blocked;
  const steady = useSteadySend(waits, written);
  const submitButton = useRef<HTMLButtonElement>(null);
  const localForm = useRef<HTMLFormElement>(null);
  const readerForm = useContext(OpeningForm);
  const formRef = readerForm ?? localForm;
  useEscapeLayer(!!onCancel, ESCAPE_LAYER.input, () => onCancel?.());
  useOpeningFocus(readerForm ? null : true, () => () => ({ complete: !!formRef.current, focus: () => { focusOpeningForm(formRef.current); } }));
  const cancelLabel = t("inlineForm.cancel");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isComposingTarget(document.activeElement) || waits || disabled || pending) return;
    onSubmit();
  };
  const keys = (event: KeyboardEvent<HTMLFormElement>) => {
    if (isComposingKey(event)) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); submitButton.current?.click(); }
  };
  return (
    <form ref={formRef} data-inline-form data-edit-surface aria-busy={pending || undefined}
      onSubmit={submit} onKeyDown={keys} className="relative rounded-control bg-raised text-base">
      {children}
      {error && <FieldError>{error}</FieldError>}
      <div className="mt-2 flex flex-wrap items-center justify-end gap-2" data-draft-actions>
        {note && <span className="mr-auto text-xs text-muted [overflow-wrap:anywhere]">{note}</span>}
        {pending && <span role="status" className="mr-auto text-xs text-muted">{t("draft.saving")}</span>}
        {onCancel && <Button size="small" type="button" variant="quiet" onClick={onCancel}
          aria-label={cancelLabel} title={cancelLabel}>
          {cancelLabel}
        </Button>}
        <Button ref={submitButton} size="small" type="submit" disabled={pending || disabled || steady.disabled} onClick={steady.press()}
          aria-label={submitLabel} title={submitLabel}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
