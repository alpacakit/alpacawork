import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeading } from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field";
import { ChangeReasonField, changeReasonText } from "./ChangeReasonField";

/**
 * Shared confirmation dialog for settings changes that require a change reason.
 * Mount only while open so the draft reason resets cleanly on every open.
 */
export function ChangeReasonDialog({
  title,
  confirmLabel,
  cancelLabel,
  pending,
  error,
  description,
  dialogData,
  confirmData,
  onCancel,
  onConfirm,
}: {
  title: string;
  confirmLabel: string;
  cancelLabel?: string;
  pending: boolean;
  error?: string;
  description?: ReactNode;
  dialogData?: Record<string, string>;
  confirmData?: Record<string, string>;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}) {
  const { t } = useTranslation("changes");
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const text = changeReasonText(reason);
  const close = () => { if (!pending) onCancel(); };
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent {...dialogData}>
        <DialogHeading title={title} />
        <DialogBody>
          {description}
          <ChangeReasonField
            id={reasonId}
            value={reason}
            onChange={setReason}
            disabled={pending}
            className={description ? "mt-type-block" : undefined}
          />
          {error && <FieldError className="mt-type-block">{error}</FieldError>}
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={close}>{cancelLabel ?? t("restore.cancel")}</Button>
            <Button {...confirmData} disabled={pending || text === ""} onClick={() => { if (text) onConfirm(text); }}>
              {confirmLabel}
            </Button>
          </DialogFooter>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
