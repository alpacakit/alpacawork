import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { policyKey } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { FieldHint } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Textarea } from "@/components/ui/textarea";
import { openItemChangeHistory } from "@/features/change-history/open";
import { cn } from "@/lib/utils";

/**
 * The box one policy is written in, global (`project` null) or a project's own, with its length and the way to its
 * changes under it. `length` is null where the policy is not read yet: the box is then only shown.
 */
export function PolicyEditor({ id, project, length, className, ...field }: Omit<ComponentProps<typeof Textarea>, "id"> & {
  id: string; project: string | null; length: number | null;
}) {
  const { t } = useTranslation("panels");
  return <>
    <Textarea id={id} dir="auto" aria-describedby={length === null ? undefined : `${id}-count`} className={cn("whitespace-pre-wrap", className)} {...field} />
    <div className="flex items-center justify-between gap-2">
      {length !== null && <Button type="button" variant="ref" data-policy-change-history={policyKey(project)} className="gap-1.5 text-xs narrow:min-h-11"
        onClick={() => openItemChangeHistory({ kind: "policy", target: policyKey(project), project })}>
        <Icon name="history" className="size-3.5" />
        <span>{t("changes:openItemHistory")}</span>
      </Button>}
      <FieldHint id={`${id}-count`} className="ms-auto mt-0 text-end tabular-nums" aria-hidden={length === null}>
        {length === null ? "\u00a0" : t("project.policyCount", { count: length })}
      </FieldHint>
    </div>
  </>;
}
