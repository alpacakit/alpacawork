import type { ReactNode } from "react";
import { DialogFooter } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { FieldHint } from "@/components/ui/field";

/** A settings editor's actions sit outside the fields' scroll area, on both widths. */
export function SettingsActions({ status, issues, className, children }: {
  status: string;
  issues?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return <DialogFooter className={cn("mt-0 flex-none flex-wrap justify-between gap-x-4 gap-y-2 px-(--pane-side) py-3 narrow:mt-0", className)}>
    {issues && <div className="max-h-[23dvh] w-full space-y-2 overflow-y-auto">{issues}</div>}
    <FieldHint role="status" className="my-0 min-w-0 flex-1 basis-28">{status}</FieldHint>
    <div className="ms-auto flex max-w-full flex-wrap justify-end gap-2">{children}</div>
  </DialogFooter>;
}
