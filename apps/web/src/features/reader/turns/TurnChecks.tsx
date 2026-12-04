import { useContext, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { Icon } from "@/components/ui/icon";
import { HeldWords } from "@/components/ui/skeleton";
import { useViewStore } from "@/state/view-store";
import { keepPressedRow } from "../reading-position";
import { CheckRow, CountOf, madeMarked } from "./Checklist";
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
 * checks passed in it and how many it left NG or still to check; or, quiet, that it checked none again.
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
 * The count's line: its words close under the title, as the closed row says them, and the ⌄ centred on them. On a phone
 * its press reaches down to a finger's height (44px) into the room under it, never up into the title, which is the row's own press.
 */
const FOLD = "flex min-h-5 items-center text-xs";
/** What a request's count says when it passed one check: the words whose room is kept while the checklist is read. */
function useHeldCount() {
  const { t } = useTurnWords();
  return `${t("turns.checklist.title")} ${t("turns.checklist.turn.ok", { n: 1 })}`;
}
/**
 * The count's line while the checklist is read, opened: a pale block where the count will stand, in the room a count
 * that opens takes, so the record's words under it stay where they are when it comes.
 */
export function HeldCheckFold() {
  return <div data-turn-check-held className="mb-3 narrow:mb-5"><p className={`m-0 ${FOLD}`}><HeldWords words={useHeldCount()} shown /></p></div>;
}
/** The count's room beside the figures while the checklist is read, closed: unseen, so the line breaks where it will. */
export function HeldCheckCount() {
  return <span data-turn-check-held className="flex-none"><HeldWords words={useHeldCount()} /></span>;
}
/** The rows at the well's foot: the list's row height, the words where the rows' words start. */
const WELL_END = "flex w-full items-center gap-1 py-[calc((--spacing(8)-1lh)/2)] pl-6 text-left text-soft hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:py-[calc((--spacing(11)-1lh)/2)]";
/** Their mark after the words: lit only with its own row, not with the record the pointer is on. */
function WellEndMark({ name }: { name: "down" | "right" }) {
  return <Icon name={name} className="size-3 flex-none text-muted group-hover/all:text-ink" />;
}
const REACH = "narrow:relative narrow:after:absolute narrow:after:inset-x-0 narrow:after:-top-1 narrow:after:-bottom-5 narrow:after:content-['']";
export function TurnCheckFold({ checks, ngFirst = true }: { checks: TurnChecks; ngFirst?: boolean }) {
  const { t } = useTurnWords();
  const list = useContext(ChecklistOf);
  const rows = useRef<HTMLUListElement>(null);
  // A record whose checks are still NG now opens to those alone, the rest behind a row that shows them; one whose NG
  // was fixed or set aside since stays closed to its count. Opened by its count, it shows all it counts. Not when the
  // checklist came while the record stood open (ngFirst false): opening then would push its words down under the reader.
  const [open, setOpen] = useState(() => ngFirst && checks.ng.some(each => each.item.status === "ng"));
  const [rest, setRest] = useState(!open);
  const counted = checks.ng.length + checks.unchecked.length + checks.ok.length;
  const others = checks.unchecked.length + checks.ok.length;
  // It stands a little further from what the record says than from its title above; on a phone, past where its press
  // reaches. One with nothing to open keeps the same room, so the words under it stand where they will whatever it says.
  if (!list || !counted) return <p data-turn-check-fold className={`m-0 mb-3 narrow:mb-5 ${FOLD}`}><TurnCheckCount checks={checks} /></p>;
  const tagged = madeMarked(list);
  // The row that showed the rest goes; the first of the rows it showed takes its place, and the keyboard's place with it.
  const showRest = () => {
    flushSync(() => setRest(true));
    rows.current?.querySelectorAll<HTMLElement>(":scope > li > button")[checks.ng.length]?.focus({ preventScroll: true });
  };
  return <div data-turn-check-fold className="mb-3 narrow:mb-5">
    <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); if (!open) setRest(true); setOpen(!open); }} className={`group/row ${FOLD} ${REACH} gap-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink`}>
      <TurnCheckCount checks={checks} /><DisclosureChevron open={open} /></button>
    <DisclosureBody open={open}><ul ref={rows} className="m-0 mt-1 list-none rounded-md bg-well px-3 pt-1 narrow:mt-4">
      {checks.ng.map(each => <CheckRow key={each.item.id} item={each.item} senders={list.senders} tagged={tagged} sent={each} inWell />)}
      {/* The rest, folded, as one row of the rows' own height, its words where theirs start. */}
      {!rest && others > 0 && <li className="border-t border-rule"><button type="button" data-more-checks onClick={showRest} className={`group/all ${WELL_END}`}>
        {t("turns.checklist.more", { n: others })}<WellEndMark name="down" /></button></li>}
      {rest && checks.unchecked.map(item => <CheckRow key={item.id} item={item} senders={list.senders} tagged={tagged} then="unchecked" inWell />)}
      {rest && checks.ok.map(each => <CheckRow key={each.item.id} item={each.item} senders={list.senders} tagged={tagged} sent={each} inWell />)}
      {/* What it counts is this request's part: the whole list is on the Context page. It closes the well with no padding
          below it, so its words stand midway between its rule and the well's edge. A row of the list's own height and
          words, said as the lines above say when, its words where theirs start. Under the folded rest it would be a
          second way out of the same few rows, so it comes with them. */}
      {(rest || others === 0) && <li className="border-t border-rule"><button type="button" data-all-checks onClick={() => useViewStore.getState().setReaderPane("about")} className={`group/all ${WELL_END}`}>
        {t("turns.checklist.all", { n: list.summary.ok + list.summary.ng + list.summary.unchecked })}<WellEndMark name="right" /></button></li>}</ul></DisclosureBody>
  </div>;
}
