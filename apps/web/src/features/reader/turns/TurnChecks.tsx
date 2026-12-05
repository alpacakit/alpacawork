import { useContext, useState, type ReactNode } from "react";
import type { CheckStatus } from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { HeldWords } from "@/components/ui/skeleton";
import { keepPressedRow } from "../reading-position";
import { CountOf, Folders } from "./Checklist";
import { ChecklistOf, useChecklistRead, type TurnChecks } from "./turn-checks";
import { useTurnWords } from "./turn-words";

/** Hands History's records the Task's checklist, read here so a new read redraws the records that use it, not History whole. */
export function ChecklistOfTask({ taskId, last, children }: { taskId: string; last: string | undefined; children: ReactNode }) {
  const read = useChecklistRead(taskId, last);
  const list = last === undefined ? undefined : read.data?.checklist ?? (read.isError ? undefined : null);
  return <ChecklistOf.Provider value={list}>{children}</ChecklistOf.Provider>;
}

/**
 * Beside a request's time and tokens, under the record it ended with: "Checks OK 2 · NG 1 · Unchecked 1", how many
 * checks passed in it and how many it left NG or still to check; or, quiet, that every check had passed before it.
 */
export function TurnCheckCount({ checks }: { checks: TurnChecks }) {
  const { t } = useTurnWords();
  const { ok, ng, unchecked } = checks;
  const parts = [
    ok.length > 0 && <CountOf key="ok" status="ok" className="text-done">{t("turns.checklist.turn.ok", { n: ok.length })}</CountOf>,
    ng.length > 0 && <CountOf key="ng" status="ng" className="text-(--sent-back)">{t("turns.checklist.ng", { n: ng.length })}</CountOf>,
    unchecked.length > 0 && <CountOf key="unchecked" status="unchecked" className="text-ink">{t("turns.checklist.unchecked", { n: unchecked.length })}</CountOf>,
  ].filter(Boolean);
  // Each count stays whole and the line wraps between them, as the checklist's own line does.
  // With none, it is one sentence that names the checks itself, so it stands without the label before the counts.
  if (!parts.length) return <span data-turn-checks className="flex-none whitespace-nowrap text-soft">{t("turns.checklist.turn.none")}</span>;
  return <span data-turn-checks className="flex-none tabular-nums">
    <span className="mr-1.5 whitespace-nowrap text-soft">{t("turns.checklist.title")}</span>
    {parts.flatMap((part, at) => at ? [<span key={`dot${at}`} className="text-muted">{t("turns.checklist.dot")}</span>, part] : [part])}</span>;
}

/**
 * At the end of the record a request ended with, opened, after what it says: its count, pressed to open the checks it
 * counts as they stood when it ended, under their folders' names, as the checklist draws them; under them, folded,
 * what had passed before it. It is a press of its own, kept away from the record's title, which is the row's press.
 * Its line is a row's height, a finger's (44px) on a phone.
 */
const FOLD = "flex min-h-8 w-full items-center text-xs narrow:min-h-11";
/** What a request's count says when it passed one check: the words whose room is kept while the checklist is read. */
function useHeldCount() {
  const { t } = useTurnWords();
  return `${t("turns.checklist.title")} ${t("turns.checklist.turn.ok", { n: 1 })}`;
}
/**
 * The count's line while the checklist is read, opened: a pale block where the count will stand, in the room a count
 * that opens takes, so what is under it stays where it is when it comes.
 */
export function HeldCheckFold() {
  return <div data-turn-check-held className="mt-3"><p className={`m-0 ${FOLD}`}><HeldWords words={useHeldCount()} shown /></p></div>;
}
/** The count's room beside the figures while the checklist is read: unseen, so the line breaks where it will. */
export function HeldCheckCount() {
  return <span data-turn-check-held className="flex-none"><HeldWords words={useHeldCount()} /></span>;
}
/** The row at the well's foot that opens what had passed before: the list's row height, its words where the folders' start. */
const WELL_FOOT = "group/all flex w-full items-center gap-1 py-[calc((--spacing(8)-1lh)/2)] text-left text-soft hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:py-[calc((--spacing(11)-1lh)/2)]";
export function TurnCheckFold({ checks, ngFirst = true }: { checks: TurnChecks; ngFirst?: boolean }) {
  const list = useContext(ChecklistOf);
  // A record whose checks are still NG now opens to them; one whose NG was fixed or set aside since stays closed to its
  // count. Not when the checklist came while the record stood open, nor above a waiting question, which it would push
  // down (ngFirst false): what it opens would come unasked.
  const [open, setOpen] = useState(() => ngFirst && checks.ng.some(item => item.status === "ng"));
  const [before, setBefore] = useState(false);
  const { t } = useTurnWords();
  // Each check it counts in the state it was left in; what had passed before it and was not checked again, passed.
  const then = new Map<string, CheckStatus>([
    ...checks.ng.map(item => [item.id, "ng"] as const), ...checks.unchecked.map(item => [item.id, "unchecked"] as const),
    ...checks.ok.map(item => [item.id, "ok"] as const)]);
  const kept = new Set(checks.kept.map(item => item.id));
  // One with nothing to open keeps the same room, so what is under it stands where it will whatever it says.
  if (!list || !then.size && !kept.size) return <p data-turn-check-fold className={`m-0 mt-3 ${FOLD}`}><TurnCheckCount checks={checks} /></p>;
  const counted = <Folders list={list} inWell shown={item => { const status = then.get(item.id); return status && { item, status, at: checks.at }; }} />;
  const earlier = <Folders list={list} inWell shown={item => kept.has(item.id) ? { item, status: "ok", at: checks.at } : undefined} />;
  return <div data-turn-check-fold className="mt-3">
    <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); setOpen(!open); }} className={`group/row ${FOLD} gap-1 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink`}>
      <TurnCheckCount checks={checks} /><DisclosureChevron open={open} /></button>
    {/* A request that counted none opens straight to what had passed before it; one that counted some lists them, and
        under them what had passed before, opened in place below. */}
    <DisclosureBody open={open}><ul className="m-0 mt-1 list-none rounded-md bg-well px-3 py-1">
      {then.size ? <>{counted}
        {kept.size > 0 && <li className="border-t border-rule">
          <button type="button" data-passed-before aria-expanded={before} onClick={event => { keepPressedRow(event.currentTarget); setBefore(!before); }} className={WELL_FOOT}>
            {t("turns.checklist.passedBefore", { n: kept.size })}<DisclosureChevron open={before} /></button>
          {/* Stepped in under its row, as a folder's checks are under its name, so its folders read as this row's. */}
          <DisclosureBody open={before}><ul className="m-0 list-none p-0 pl-3">{earlier}</ul></DisclosureBody></li>}</>
        : earlier}</ul></DisclosureBody>
  </div>;
}
