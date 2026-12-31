import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AutomationPassMark } from "@alpacawork/contract/automation";
import { Button } from "@/components/ui/button";
import { InlineDisclosureMark, OpeningBody, useOpening } from "@/components/ui/disclosure";
import { useSendDisabled } from "@/data/send-wait";
import { makeRoomForTarget } from "@/features/coordinator/follow-task";
import { WorkSeconds } from "@/features/coordinator/parts";
import { openAutomationBeside } from "@/features/inbox/state";
import { cn } from "@/lib/utils";
import { usePassAsWritten } from "./home-data";
import { LazyPassCompare } from "./lazy";
import { reasonWords } from "./reason-words";

const NONE: readonly AutomationPassMark[] = [], NOBODY: ReadonlySet<string> = new Set();
type Step = AutomationPassMark["steps"][number];
const named = ({ automation }: Step) => `${automation.id} ${automation.name}`;
const LINE = "m-0 flex min-w-0 flex-wrap items-baseline gap-x-2";
/** An automation is mostly done in a fraction of a second: only a wait someone notices is said. */
const NOTICED_MS = 800;

/** What automations did with words on their way, said under them; nothing where they arrived untouched and nothing went wrong. */
export function PassMarks({ passes, className }: { passes: readonly AutomationPassMark[] | undefined; className?: string }) {
  const said = useSaid(passes ?? NONE);
  return said.length ? <div data-pass-marks className={cn("flex min-w-0 flex-col gap-1 text-xs text-muted", className)}>
    {said.map(pass => pass.passing ? <Passing key={pass.id} pass={pass} /> : <Passed key={pass.id} pass={pass} />)}
  </div> : null;
}

/** The marks to draw: one still passing only once its wait is noticed, so that a short one takes up no room. */
function useSaid(passes: readonly AutomationPassMark[]) {
  const [noticed, setNoticed] = useState(NOBODY);
  const passing = passes.filter(pass => pass.passing).map(({ id }) => id).join(" ");
  useEffect(() => {
    if (!passing) return;
    const timer = setTimeout(() => setNoticed(new Set(passing.split(" "))), NOTICED_MS);
    return () => clearTimeout(timer);
  }, [passing]);
  return passes.filter(pass => !pass.passing || pass.steps.length > 0 && noticed.has(pass.id));
}

/** The automation at work on the words, how long they have waited, and the way to let them go on as they are. */
function Passing({ pass }: { pass: AutomationPassMark }) {
  const { t } = useTranslation("automations");
  const disabled = useSendDisabled(), asWritten = usePassAsWritten();
  const name = named(pass.steps.find(({ outcome }) => outcome === null) ?? pass.steps.at(-1)!), { kind, title } = pass;
  return <div data-pass="passing" className={LINE}>
    <span role="status" className="min-w-0 [overflow-wrap:anywhere]">{title !== null && (kind === "report" || kind === "question" || kind === "comment") ? t(`pass.waiting.${kind}`, { name, title }) : t("pass.passing", { name })}</span>
    {/* As wide as three digits from the start, so that the button beside it stays where it is. */}
    <span className="min-w-[calc(3ch+1.5em)] flex-none"><WorkSeconds at={pass.at} /></span>
    <Button variant="ref" size="note" data-pass-as-written className="touch-target-y [--touch-room-y:--spacing(3)]" disabled={disabled || asWritten.isPending || asWritten.data?.asWritten}
      onClick={() => asWritten.mutate(pass.id)}>{t("pass.passAsWritten")}</Button>
  </div>;
}

/** Who changed the words, opening onto what changed; and each automation left out, opening its run, which says why. */
function Passed({ pass }: { pass: AutomationPassMark }) {
  const { t } = useTranslation("automations");
  const [open, setOpen] = useState(false), opening = useOpening(open);
  const changers = pass.changed ? pass.steps.filter(({ outcome }) => outcome === "changed") : [];
  const left = pass.steps.filter(({ outcome, reasonKind }) => (outcome === "failed" || outcome === "skipped") && reasonKind !== "passed_as_written");
  return <>
    {changers.length > 0 && <div data-pass="changed">
      <Button variant="ref" size="note" data-pass-compare aria-expanded={open} aria-busy={opening.busy || undefined} className="touch-target-y text-start whitespace-normal [--touch-room-y:--spacing(3)]"
        onClick={() => setOpen(!open)}>{t("pass.changed", { name: changers.map(named).join(t("listJoin")) })}<InlineDisclosureMark open={open} busy={opening.waited} /></Button>
      <OpeningBody opening={opening} swap=""><div className="pt-1.5"><LazyPassCompare pass={pass.id} /></div></OpeningBody>
    </div>}
    {left.map(step => <div key={step.automation.id} data-pass="skipped"><Button variant="ref" size="note" className="touch-target-y text-start whitespace-normal [--touch-room-y:--spacing(3)]"
      onClick={() => { makeRoomForTarget(); openAutomationBeside(step.automation.id, step.run === null ? {} : { view: { pane: "log", run: step.run } }); }}>
      {t("pass.skipped", { name: named(step), reason: (step.reasonKind && reasonWords(t, step.reasonKind)) || t("runs.reason.other") })}</Button></div>)}
    {pass.steps.some(({ reasonKind }) => reasonKind === "passed_as_written") && <p data-pass="as-written" className="m-0">{t("pass.asWritten")}</p>}
  </>;
}

const HistoryPasses = createContext(NONE);
/** The marks that came with a task's History, for every record of it. */
export function HistoryPassMarks({ passes, children }: { passes: readonly AutomationPassMark[] | undefined; children: ReactNode }) {
  return <HistoryPasses.Provider value={passes ?? NONE}>{children}</HistoryPasses.Provider>;
}
/** The marks under one record of the History, by its ID; under a `reply`, by the ID of its Run, which a record may have as its own. */
export function RecordPassMarks({ record, reply = false, className }: { record: string | undefined; reply?: boolean; className?: string }) {
  return <PassMarks passes={useContext(HistoryPasses).filter(pass => pass.record !== null && pass.record === record && (pass.kind === "reply") === reply)} className={className} />;
}
/** What an AI's command still waits to record: it has no record to stand under yet. */
export function UnrecordedPassMarks({ className }: { className?: string }) {
  return <PassMarks passes={useContext(HistoryPasses).filter(({ record }) => record === null)} className={className} />;
}
