import { useContext, useState, type ReactNode } from "react";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { keepPressedRow } from "../reading-position";
import { CheckRow, madeMarked } from "./Checklist";
import { ChecklistOf, useChecklistRead, type TurnChecks } from "./turn-checks";
import { useTurnWords } from "./turn-words";

/** Hands History's records the Task's checklist, read here so a new read redraws the records that use it, not History whole. */
export function ChecklistOfTask({ taskId, last, children }: { taskId: string; last: string | undefined; children: ReactNode }) {
  const list = useChecklistRead(taskId, last).data?.checklist;
  return <ChecklistOf.Provider value={last === undefined ? undefined : list}>{children}</ChecklistOf.Provider>;
}

/**
 * Beside a request's time and tokens, under the record it ended with: "Checks OK 2 · NG 1 · Unchecked 1", how many
 * checks passed in it and how many it left NG or still to check; or, quiet, that it checked none again.
 */
export function TurnCheckCount({ checks }: { checks: TurnChecks }) {
  const { t } = useTurnWords();
  const { ok, ng, unchecked } = checks;
  const parts = [
    ok.length > 0 && <span key="ok" className="whitespace-nowrap text-done">{t("turns.checklist.turn.ok", { n: ok.length })}</span>,
    ng.length > 0 && <span key="ng" className="whitespace-nowrap text-(--sent-back)">{t("turns.checklist.ng", { n: ng.length })}</span>,
    unchecked.length > 0 && <span key="unchecked" className="whitespace-nowrap text-ink">{t("turns.checklist.unchecked", { n: unchecked.length })}</span>,
  ].filter(Boolean);
  // Each count stays whole and the line wraps between them, as the checklist's own line does.
  return <span data-turn-checks className="flex-none tabular-nums">
    <span className="mr-1.5 whitespace-nowrap text-soft">{t("turns.checklist.title")}</span>
    {parts.length ? parts.flatMap((part, at) => at ? [<span key={`dot${at}`} className="text-muted">{t("turns.checklist.dot")}</span>, part] : [part])
      : <span className="whitespace-nowrap text-muted">{t("turns.checklist.turn.unchanged")}</span>}</span>;
}

/**
 * At the top of the record a request ended with, opened, under its title: its count, pressed to open the checks it
 * counts, each drawn and opened as the checklist draws it: what it left NG, then still to check, then what passed in it
 * with when and what was said. What stayed passed from an earlier request is not counted, nor listed.
 */
/**
 * The count's line, a little into the room over it (the opening body clips what goes past its top): its words stand
 * close under the title. On a phone its press reaches down into the room under it as well.
 */
const FOLD = "mb-2 -mt-1 min-h-7 text-xs";
export function TurnCheckFold({ checks }: { checks: TurnChecks }) {
  const list = useContext(ChecklistOf);
  const [open, setOpen] = useState(false);
  const counted = checks.ng.length + checks.unchecked.length + checks.ok.length;
  if (!list || !counted) return <p data-turn-check-fold className={`${FOLD} flex items-center`}><TurnCheckCount checks={checks} /></p>;
  const tagged = madeMarked(list);
  return <div data-turn-check-fold className={FOLD}>
    <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); setOpen(!open); }} className="group/row relative flex min-h-7 items-center gap-1 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:after:absolute narrow:after:inset-x-0 narrow:after:top-0 narrow:after:-bottom-2 narrow:after:content-['']">
      <TurnCheckCount checks={checks} /><DisclosureChevron open={open} /></button>
    <DisclosureBody open={open}><ul className="m-0 mt-1 list-none rounded-md bg-well px-3 py-1">
      {checks.ng.map(each => <CheckRow key={each.item.id} item={each.item} senders={list.senders} tagged={tagged} sent={each} inWell />)}
      {checks.unchecked.map(item => <CheckRow key={item.id} item={item} senders={list.senders} tagged={tagged} then="unchecked" inWell />)}
      {checks.ok.map(each => <CheckRow key={each.item.id} item={each.item} senders={list.senders} tagged={tagged} sent={each} inWell />)}</ul></DisclosureBody>
  </div>;
}
