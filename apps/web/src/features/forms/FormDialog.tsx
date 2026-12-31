import { useCheckShownHere } from "@/data/write-intent";
import { useSteadySend } from "@/data/send-wait";
import { useRef, type ReactNode, type Ref } from "react";
import { useFormState, type FieldValues } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeading,
} from "@/components/ui/dialog";
import { useWriteDisabled } from "@/data/queries";
import { useDialogStore } from "@/state/dialog-store";
import { FormError, SubmitButton, type ServerForm } from "./server-form";

type FormContentProps<T extends FieldValues> = {
  submitLabel: string;
  pendingLabel?: string;
  form: ServerForm<T>;
  onReread?: () => Promise<void>;
  checkRequired?: boolean;
  checkMessage?: string;
  /** The write whose check this form shows: its toast waits while the form shows it. */
  checking?: string;
  fieldsDisabled?: boolean;
  rereadLabel?: string;
  disabled?: boolean;
  children?: ReactNode;
};

/** A form's fields, recovery and actions, used by both settings and the run confirmation. */
export function FormContents<T extends FieldValues>({
  submitLabel, pendingLabel, form, onReread, checkRequired, checkMessage, checking, fieldsDisabled, rereadLabel,
  disabled, children, formRef,
}: FormContentProps<T> & { formRef?: Ref<HTMLFormElement> }) {
  const { t } = useTranslation("forms");
  useCheckShownHere(checking, !!checkRequired);
  const close = useDialogStore((state) => state.close);
  const writeDisabled = useWriteDisabled();
  const steady = useSteadySend(writeDisabled, () => JSON.stringify(form.getValues()));
  const { isSubmitting } = useFormState({ control: form.control });
  return <form ref={formRef} onSubmit={event => { event.preventDefault(); if (!writeDisabled && !disabled) void form.save(); }}>
    {children && <fieldset disabled={isSubmitting || fieldsDisabled} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">{children}</fieldset>}
    <FormError form={form} onReread={onReread} checkRequired={checkRequired} checkMessage={checkMessage} rereadLabel={rereadLabel} />
    <DialogFooter>
      <Button type="button" variant="outline" onClick={() => close()}>{t("formDialog.cancel")}</Button>
      <SubmitButton form={form} label={submitLabel} pendingLabel={pendingLabel} type="submit" disabled={disabled || steady.disabled} onClick={steady.press()} />
    </DialogFooter>
  </form>;
}

/** The modal frame for a run confirmation. */
export function FormDialog<T extends FieldValues>({ title, description, ...form }: FormContentProps<T> & {
  title: string; description: string;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const close = useDialogStore(state => state.close);

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        onOpenAutoFocus={(event) => {
          // The first field takes the focus, with the caret at the start. With
          // no field (a confirmation), nothing takes focus and the title keeps it.
          const first = formRef.current?.querySelector("input, textarea, select");
          if (first instanceof HTMLInputElement && first.type === "hidden") return;
          if (first instanceof HTMLInputElement || first instanceof HTMLTextAreaElement) first.setSelectionRange(0, 0);
          if (!(first instanceof HTMLElement)) return;
          event.preventDefault();
          first.focus();
        }}
      >
        <DialogHeading title={title} description={description} />
        <DialogBody>
          <FormContents {...form} formRef={formRef} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
