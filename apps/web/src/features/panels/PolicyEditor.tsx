import { useEffect, useRef, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { policyKey } from "@alpacawork/contract";
import { Button } from "@/components/ui/button";
import { FieldError, FieldHint } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Textarea } from "@/components/ui/textarea";
import type { PolicyNotSaved } from "@/data/policies";
import { openChangeHistory } from "@/features/change-history/open";
import { changeHistoryPlace } from "@/features/change-history/place";
import { cn } from "@/lib/utils";

/** Why a policy's last save was not made: serve's words for a refusal, or what `PolicyNotSaved` found. */
export type PolicyProblem = string | PolicyNotSaved;

/**
 * The box one policy is written in, global (`project` null) or a project's own, with its length and the way to its
 * changes under it. `length` is null where the policy is not read yet: the box is then only shown. After a save not
 * made, `problem` says why under the box, beside the policy as saved elsewhere, which `onTakeSaved` puts in the box.
 */
export function PolicyEditor({ id, project, length, problem, onTakeSaved, className, ...field }: Omit<ComponentProps<typeof Textarea>, "id"> & {
  id: string; project: string | null; length: number | null; problem?: PolicyProblem; onTakeSaved: () => void;
}) {
  const { t } = useTranslation("panels");
  const saved = typeof problem === "object" ? problem.current : null;
  return <div className="flex min-w-0 flex-col gap-2">
    <Textarea id={id} dir="auto" aria-invalid={!!problem} aria-describedby={problem ? policyProblemId(id) : length === null ? undefined : `${id}-count`} className={cn("whitespace-pre-wrap", className)} {...field} />
    <div className="flex items-center justify-between gap-2">
      {length !== null && <Button type="button" variant="ref" data-policy-change-history={policyKey(project)} className="gap-1.5 text-xs narrow:min-h-11"
        onClick={() => openChangeHistory(changeHistoryPlace({ kind: "policy", target: policyKey(project) }))}>
        <Icon name="history" className="size-3.5" />
        <span>{t("changes:openItemHistory")}</span>
      </Button>}
      <FieldHint id={`${id}-count`} className="ms-auto mt-0 text-end tabular-nums" aria-hidden={length === null}>
        {length === null ? "\u00a0" : t("project.policyCount", { count: length })}
      </FieldHint>
    </div>
    {problem && <div className="flex min-w-0 flex-col items-start gap-2">
      <FieldError id={policyProblemId(id)} className="mt-0">
        {typeof problem === "string" ? problem : t(saved ? "settings.policy.changedElsewhere" : "settings.policy.unconfirmed")}
      </FieldError>
      {saved && <>
        <p id={`${id}-saved`} className="m-0 text-sm text-muted">{t("settings.policy.savedNow")}</p>
        <div data-policy-saved role="group" tabIndex={0} aria-labelledby={`${id}-saved`} dir="auto"
          className="max-h-[min(16rem,35dvh)] w-full overflow-y-auto rounded-box border border-line px-3 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {saved.text || <span className="text-muted">{t("settings.policy.savedEmpty")}</span>}
        </div>
        <Button type="button" variant="outline" onClick={onTakeSaved}>{t("settings.policy.takeSaved")}</Button>
      </>}
    </div>}
  </div>;
}

/** Where a policy's box says why it was not saved. */
const policyProblemId = (id: string) => `${id}-problem`;

/** Brings why box `id` was not saved into view, once for each save not made and only when the box is `shown`. */
export function useShowPolicyProblem(id: string | null, problem: unknown, shown = true) {
  const seen = useRef<unknown>(null);
  useEffect(() => {
    if (!id || !problem || !shown || seen.current === problem) return;
    seen.current = problem;
    document.getElementById(policyProblemId(id))?.scrollIntoView?.({ block: "center" });
  }, [id, problem, shown]);
}
