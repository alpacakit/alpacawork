import { useContext, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { HeldWords } from "@/components/ui/skeleton";
import { keepPressedRow } from "../reading-position";
import { CheckRow, CountOf, madeMarked, openFirst } from "./Checklist";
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
 * checks passed in it and how many it left NG or still to check; or, quiet, that it added no check.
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
 * At the top of the record a request ended with, opened, under its title: its count, pressed to open the checks it
 * counts, each drawn and opened as the checklist draws it: what it left NG, then still to check, then what passed in it
 * with when and what was said; under them, the rest of the checklist, opened in place.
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
/** The rows at the well's foot that open more of it: the list's row height, their words where the rows' words start. */
const WELL_FOOT = "group/all flex w-full items-center gap-1 py-[calc((--spacing(8)-1lh)/2)] pl-6 text-left text-soft hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:py-[calc((--spacing(11)-1lh)/2)]";
const REACH = "narrow:relative narrow:after:absolute narrow:after:inset-x-0 narrow:after:-top-1 narrow:after:-bottom-5 narrow:after:content-['']";
export function TurnCheckFold({ checks, ngFirst = true }: { checks: TurnChecks; ngFirst?: boolean }) {
  const { t } = useTurnWords();
  const list = useContext(ChecklistOf);
  const rows = useRef<HTMLUListElement>(null);
  // A record whose checks are still NG now opens to those alone, the rest of what it counted folded behind a row that
  // shows them; one whose NG was fixed or set aside since stays closed to its count. Opened by its count, it shows all
  // it counts. Not when the checklist came while the record stood open (ngFirst false): opening then would push its
  // words down under the reader.
  const [open, setOpen] = useState(() => ngFirst && checks.ng.some(each => each.item.status === "ng"));
  const [folded, setFolded] = useState(open);
  const [others, setOthers] = useState(false);
  const counted = checks.ng.length + checks.unchecked.length + checks.ok.length;
  // One alone is not folded: the row that would show it takes the room it takes.
  const more = checks.unchecked.length + checks.ok.length, folds = folded && more > 1;
  // The rest of the checklist, as it is now and in the order its own page lists it: with what this request counted
  // above it, every check is on hand without leaving the record.
  const shown = new Set([...checks.ng.map(each => each.item.id), ...checks.unchecked.map(item => item.id), ...checks.ok.map(each => each.item.id)]);
  const rest = list ? openFirst(list.groups).flatMap(group => group.items).filter(item => !shown.has(item.id)) : [];
  // It stands a little further from what the record says than from its title above; on a phone, past where its press
  // reaches. One with nothing to open keeps the same room, so the words under it stand where they will whatever it says.
  if (!list || !counted && !rest.length) return <p data-turn-check-fold className={`m-0 mb-3 narrow:mb-5 ${FOLD}`}><TurnCheckCount checks={checks} /></p>;
  const tagged = madeMarked(list);
  const row = (item: (typeof rest)[number]) => <CheckRow key={item.id} item={item} senders={list.senders} tagged={tagged} inWell />;
  // The row that showed them goes; the first of the rows it showed takes its place, and the keyboard's place with it.
  const unfold = () => {
    flushSync(() => setFolded(false));
    rows.current?.querySelectorAll<HTMLElement>(":scope > li > button")[checks.ng.length]?.focus({ preventScroll: true });
  };
  return <div data-turn-check-fold className="mb-3 narrow:mb-5">
    <button type="button" aria-expanded={open} onClick={event => { keepPressedRow(event.currentTarget); if (!open) setFolded(false); setOpen(!open); }} className={`group/row ${FOLD} ${REACH} gap-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink`}>
      <TurnCheckCount checks={checks} /><DisclosureChevron open={open} /></button>
    {/* A request that counted none opens straight to every check; one that counted some lists them, and under them the
        rest, opened in place below. */}
    <DisclosureBody open={open}><ul ref={rows} className={`m-0 mt-1 list-none rounded-md bg-well px-3 pt-1 narrow:mt-4 ${counted && (folds || rest.length) ? "" : "pb-1"}`}>
      {checks.ng.map(each => <CheckRow key={each.item.id} item={each.item} senders={list.senders} tagged={tagged} sent={each} inWell />)}
      {/* What it counted besides its NG, folded, as a row of the rows' own height. The rest of the checklist comes with
          them: under the folded ones it would be a second row that opens more, for fewer at hand. */}
      {folds && <li className="border-t border-rule"><button type="button" data-more-checks onClick={unfold} className={WELL_FOOT}>
        {t("turns.checklist.more", { n: more })}<DisclosureChevron open={false} /></button></li>}
      {!folds && checks.unchecked.map(item => <CheckRow key={item.id} item={item} senders={list.senders} tagged={tagged} then="unchecked" inWell />)}
      {!folds && checks.ok.map(each => <CheckRow key={each.item.id} item={each.item} senders={list.senders} tagged={tagged} sent={each} inWell />)}
      {counted ? !folds && rest.length > 0 && <li className="border-t border-rule">
        {/* Closed, it ends the well with no padding below it, so its words stand midway between its rule and the well's
            edge; opened, the checks under it end the well as any list of them does. Its words start where the checks' do. */}
        <button type="button" data-other-checks aria-expanded={others} onClick={event => { keepPressedRow(event.currentTarget); setOthers(!others); }} className={WELL_FOOT}>
          {t("turns.checklist.others", { n: rest.length })}<DisclosureChevron open={others} /></button>
        <DisclosureBody open={others}><ul className="m-0 list-none p-0 pb-1">{rest.map(row)}</ul></DisclosureBody></li>
        : rest.map(row)}</ul></DisclosureBody>
  </div>;
}
