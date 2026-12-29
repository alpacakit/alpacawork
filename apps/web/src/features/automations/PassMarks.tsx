import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AutomationPassMark } from "@alpacawork/contract/automation";
import { Button } from "@/components/ui/button";
import { DisclosureBody, InlineDisclosureMark } from "@/components/ui/disclosure";
import { useWriteDisabled } from "@/data/queries";
import { WorkSeconds } from "@/features/coordinator/parts";
import { openAutomationBeside } from "@/features/inbox/state";
import { cn } from "@/lib/utils";
import { usePassAsWritten, useTaskPasses } from "./home-data";
import { LazyPassCompare } from "./lazy";
import { reasonWords } from "./reason-words";

type Step = AutomationPassMark["steps"][number];
const named = ({ automation }: Step) => `${automation.id} ${automation.name}`;
const LINE = "m-0 flex min-w-0 flex-wrap items-baseline gap-x-2";
/** An automation is mostly done in a fraction of a second: only a wait someone notices is said. */
const NOTICED_MS = 800;

/** What automations did with words on their way, said under them; nothing where they arrived untouched and nothing went wrong. */
export function PassMarks({ passes, className }: { passes: readonly AutomationPassMark[] | undefined; className?: string }) {
  return passes?.length ? <div data-pass-marks className={cn("flex min-w-0 flex-col gap-1 text-xs text-muted", className)}>
    {passes.map(pass => pass.passing ? <Passing key={pass.id} pass={pass} /> : <Passed key={pass.id} pass={pass} />)}
  </div> : null;
}

/** The automation at work on the words, how long they have waited, and the way to let them go on as they are. */
function Passing({ pass }: { pass: AutomationPassMark }) {
  const { t } = useTranslation("automations");
  const disabled = useWriteDisabled(), skip = usePassAsWritten();
  const [noticed, setNoticed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setNoticed(true), NOTICED_MS);
    return () => clearTimeout(timer);
  }, []);
  const step = pass.steps.find(({ outcome }) => outcome === null) ?? pass.steps.at(-1);
  if (!noticed || !step) return null;
  return <div data-pass="passing" className={LINE}>
    <span role="status" className="min-w-0 [overflow-wrap:anywhere]">{t("pass.passing", { name: named(step) })}</span>
    <WorkSeconds at={pass.at} />
    <Button variant="ref" size="note" data-pass-as-written className="touch-target-y [--touch-room-y:--spacing(3)]" disabled={disabled || skip.isPending || skip.data?.skipped}
      onClick={() => skip.mutate(pass.id)}>{t("pass.passAsIs")}</Button>
  </div>;
}

/** Who changed the words, opening onto what changed; and each automation left out, opening its run, which says why. */
function Passed({ pass }: { pass: AutomationPassMark }) {
  const { t } = useTranslation("automations");
  const [open, setOpen] = useState(false);
  const changers = pass.changed ? pass.steps.filter(({ outcome }) => outcome === "changed") : [];
  const left = pass.steps.filter(({ outcome, reasonKind }) => (outcome === "failed" || outcome === "skipped") && reasonKind !== "passed_as_is");
  return <>
    {changers.length > 0 && <div data-pass="changed">
      <Button variant="ref" size="note" data-pass-compare aria-expanded={open} className="touch-target-y text-start whitespace-normal [--touch-room-y:--spacing(3)]"
        onClick={() => setOpen(!open)}>{t("pass.changed", { name: changers.map(named).join(t("listJoin")) })}<InlineDisclosureMark open={open} /></Button>
      <DisclosureBody open={open}><div className="pt-1.5"><LazyPassCompare pass={pass.id} /></div></DisclosureBody>
    </div>}
    {left.map(step => <button key={step.automation.id} type="button" data-pass="skipped"
      onClick={() => openAutomationBeside(step.automation.id, step.run === null ? {} : { view: { pane: "log", run: step.run } })}
      className="touch-target-y min-w-0 cursor-pointer text-start [overflow-wrap:anywhere] hover:text-ink hover:underline [--touch-room-y:--spacing(3)]">
      {t("pass.skipped", { name: named(step), reason: (step.reasonKind && reasonWords(t, step.reasonKind)) || t("runs.reason.other") })}</button>)}
    {pass.steps.some(({ reasonKind }) => reasonKind === "passed_as_is") && <p data-pass="as-written" className="m-0">{t("pass.asWritten")}</p>}
  </>;
}

const TaskPasses = createContext<readonly AutomationPassMark[]>([]);
/** The marks of one task's words, read once for every record of its History. */
export function TaskPassMarks({ task, children }: { task: string; children: ReactNode }) {
  return <TaskPasses.Provider value={useTaskPasses(task) ?? NONE}>{children}</TaskPasses.Provider>;
}
const NONE: readonly AutomationPassMark[] = [];
/** The marks under one record of the task, by the record's own ID. */
export function RecordPassMarks({ record, className }: { record: string; className?: string }) {
  return <PassMarks passes={useContext(TaskPasses).filter(({ of }) => of === record)} className={className} />;
}
/** What an AI's command still waits to record: it has no record to stand under yet. */
export function UnrecordedPassMarks({ className }: { className?: string }) {
  return <PassMarks passes={useContext(TaskPasses).filter(({ of }) => of === null)} className={className} />;
}
/** The marks under a member's result, by the Run that gave it. */
export function ResultPassMarks({ task, run, className }: { task: string; run: string; className?: string }) {
  return <PassMarks passes={useTaskPasses(task)?.filter(({ of }) => of === run)} className={className} />;
}
