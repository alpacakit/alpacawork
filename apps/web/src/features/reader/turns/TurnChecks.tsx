import { useContext, useState, type ReactNode } from "react";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { useViewStore } from "@/state/view-store";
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
 * The count's line: its words close under the title, as the closed row says them, and its press a row of the checklist's
 * folders' height reaching down from them, so it is pressed as they are.
 */
const FOLD = "flex min-h-9 items-start text-xs narrow:min-h-11";
export function TurnCheckFold({ checks }: { checks: TurnChecks }) {
  const { t } = useTurnWords();
  const list = useContext(ChecklistOf);
  const [open, setOpen] = useState(false);
  const counted = checks.ng.length + checks.unchecked.length + checks.ok.length;
  if (!list || !counted) return <p data-turn-check-fold className={`m-0 ${FOLD}`}><TurnCheckCount checks={checks} /></p>;
  const tagged = madeMarked(list);
  return <div data-turn-check-fold>
    <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); setOpen(!open); }} className={`group/row ${FOLD} gap-1 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink`}>
      <TurnCheckCount checks={checks} /><DisclosureChevron open={open} /></button>
    <DisclosureBody open={open}><ul className="m-0 mb-2 list-none rounded-md bg-well px-3 py-1">
      {checks.ng.map(each => <CheckRow key={each.item.id} item={each.item} senders={list.senders} tagged={tagged} sent={each} inWell />)}
      {checks.unchecked.map(item => <CheckRow key={item.id} item={item} senders={list.senders} tagged={tagged} then="unchecked" inWell />)}
      {checks.ok.map(each => <CheckRow key={each.item.id} item={each.item} senders={list.senders} tagged={tagged} sent={each} inWell />)}
      {/* What it counts is this request's part: the whole list is on the Context page. */}
      <li className="border-t border-rule"><button type="button" data-all-checks onClick={() => useViewStore.getState().setReaderPane("about")} className={`${FOLD} w-full gap-1 text-left text-soft hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink`}>
        {t("turns.checklist.all", { n: list.summary.ok + list.summary.ng + list.summary.unchecked })}<Icon name="right" className="size-3" /></button></li></ul></DisclosureBody>
  </div>;
}
