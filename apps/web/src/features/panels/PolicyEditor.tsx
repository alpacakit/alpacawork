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
import { SavedElsewhere } from "@/features/forms/SavedElsewhere";

/** Why a policy's last save was not made: serve's words for a refusal, or what `PolicyNotSaved` found. */
export type PolicyProblem = string | PolicyNotSaved;

/**
 * The box one policy is written in, global (`project` null) or a project's own, as tall as what is written, so there is
 * no second thing to scroll; under it its length, what that length costs, and the way to its changes. `length` is null where the policy is not read yet: the box is then only shown. After a save not
 * made, `problem` says why under the box, beside the policy as saved elsewhere, which `onTakeSaved` puts in the box.
 */
export function PolicyEditor({ id, project, length, problem, onTakeSaved, ...field }: Omit<ComponentProps<typeof Textarea>, "id" | "className"> & {
  id: string; project: string | null; length: number | null; problem?: PolicyProblem; onTakeSaved: () => void;
}) {
  const { t } = useTranslation("panels");
  const saved = typeof problem === "object" ? problem.current : null;
  return <div className="flex min-w-0 flex-col gap-2">
    <Textarea id={id} dir="auto" aria-invalid={!!problem} aria-describedby={problem ? policyProblemId(id) : length === null ? undefined : `${id}-count`} className="min-h-32 whitespace-pre-wrap [field-sizing:content]" {...field} />
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      {length !== null && <Button type="button" variant="ref" data-policy-change-history={policyKey(project)} className="gap-1.5 text-sm narrow:min-h-11"
        onClick={() => openChangeHistory(changeHistoryPlace({ kind: "policy", target: policyKey(project) }))}>
        <Icon name="changeHistory" className="size-3.5" />
        <span>{t("changes:openItemHistory")}</span>
      </Button>}
      <FieldHint id={`${id}-count`} className="mt-0 tabular-nums [word-break:auto-phrase]" aria-hidden={length === null}>
        {length === null ? "\u00a0" : `${t("project.policyCount", { count: length })} · ${t("project.policyCost")}`}
      </FieldHint>
    </div>
    {problem && <div className="flex min-w-0 flex-col items-start gap-2">
      <FieldError id={policyProblemId(id)} className="mt-0">
        {typeof problem === "string" ? problem : t(saved ? "settings.policy.changedElsewhere" : "settings.policy.unconfirmed")}
      </FieldError>
      {saved && <SavedElsewhere id={id} text={saved.text} label={t("settings.policy.savedNow")} empty={t("settings.policy.savedEmpty")}
        take={t("settings.policy.takeSaved")} onTake={onTakeSaved} />}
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
