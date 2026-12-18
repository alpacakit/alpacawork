import type { ReactNode } from "react";
import { FieldHint } from "@/components/ui/field";

/** A settings editor's actions sit outside the fields' scroll area, on both widths. */
export function SettingsActions({ status, issues, children }: {
  status: string;
  issues?: ReactNode;
  children: ReactNode;
}) {
  return <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 narrow:[&_button]:min-h-control-lg">
    {issues && <div className="max-h-[23dvh] w-full space-y-2 overflow-y-auto">{issues}</div>}
    <FieldHint role="status" className="my-0 min-w-0 flex-1 basis-28">{status}</FieldHint>
    <div className="ms-auto flex max-w-full flex-wrap justify-end gap-2">{children}</div>
  </div>;
}
