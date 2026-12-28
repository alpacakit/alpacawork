import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { AutomationScopeTile } from "./AutomationMark";
import type { AutomationFacts } from "./filters";
import { asides, stageRows, stages, type Stage, type StageRow } from "./lifecycle";
import type { AutomationsPlace } from "./place";
import { PlanRow } from "./PlanRow";
import { scopeChoices } from "./ScopeFilter";
import { whenNotes, whenText } from "./words";

/** What starts on what happens to a task, along the life of one: from its creation down to its end, then what can happen at any time. */
export function AutomationLifecycle({ place, shown, open, onOpen }: {
  place: AutomationsPlace; shown: readonly AutomationFacts[]; open: string | undefined; onOpen: (id: string) => void;
}) {
  const { t } = useTranslation("automations");
  const rows = useMemo(() => stageRows(shown, place), [shown, place]);
  const names: Record<Stage, string> = {
    created: t("lifecycle.created"), request: t("lifecycle.request"), work: t("lifecycle.work"), question: t("lifecycle.question"), report: t("lifecycle.report"),
    review: t("lifecycle.review"), end: t("lifecycle.end"), held: t("lifecycle.held"), comment: t("lifecycle.comment"), signal: t("lifecycle.signal"),
  };
  const mixed = !place.scope && scopeChoices(shown).length > 1, beside = asides.filter(stage => rows.has(stage));
  const stage = (at: Stage, step: boolean) => <StageLine key={at} stage={at} name={names[at]} step={step} rows={rows.get(at) ?? []} mixed={mixed} open={open} onOpen={onOpen} />;
  return <div data-automation-lifecycle className="grid grid-cols-[fit-content(3.75rem)_0.5625rem_minmax(0,1fr)] gap-x-3 pt-2">
    {stages.map(at => stage(at, true))}
    {beside.length > 0 && <>
      <h3 className="col-span-full m-0 mt-4 border-t border-line pt-3 pb-1 text-xs font-semibold">{t("lifecycle.beside")}</h3>
      {beside.map(at => stage(at, false))}
    </>}
  </div>;
}

function StageLine({ stage, name, step, rows, mixed, open, onOpen }: {
  stage: Stage; name: string; /** One of those a task goes through in turn: a line joins them. */ step: boolean; rows: readonly StageRow[]; mixed: boolean; open: string | undefined; onOpen: (id: string) => void;
}) {
  const { t } = useTranslation("automations"), none = !rows.length;
  return <section data-automation-stage={stage} aria-label={name} className="group col-span-full grid grid-cols-subgrid">
    <h3 className={cn("m-0 mt-1 pt-1.5 text-end text-sm [word-break:auto-phrase]", none ? "font-normal text-soft" : "font-medium")}>{name}</h3>
    <span aria-hidden="true" className="relative">
      {step && <>
        <span className={cn("absolute inset-y-0 start-1 w-px bg-line", stage === stages[0] && "top-5", stage === stages.at(-1) && "bottom-auto h-5")} />
        <span className={cn("absolute rounded-full border bg-surface", none ? "start-0.5 top-[1.125rem] size-1.25 border-soft" : "start-0 top-4 size-2.25 border-muted")} />
      </>}
    </span>
    <div className="grid min-h-10 content-start gap-1 py-1">
      {rows.map(({ facts: { automation }, on }) => {
        const { when, timezone } = automation.live ?? automation.latest, own = { ...when, on };
        return <PlanRow key={automation.id} data-automation={automation.id} ground="ran" open={open === automation.id} name={automation.name} wraps
          onOpen={() => onOpen(automation.id)} end={mixed && <AutomationScopeTile project={automation.project} />}
          second={<span className="min-w-0 wrap-anywhere">{[whenText(t, own, timezone), ...whenNotes(t, own)].join(t("join"))}</span>} />;
      })}
    </div>
  </section>;
}
