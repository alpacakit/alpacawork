import { useCallback, useContext, useState, type ReactNode } from "react";
import type { CheckStatus } from "@alpacawork/contract";
import { DisclosureBody, DisclosureChevron } from "@/components/ui/disclosure";
import { watchCut } from "@/lib/words-cut";
import { CheckMark, CheckRow, madeMarked, SaidLine } from "./ChecklistLine";
import { ChecklistOf, useChecklistRead, type Result, type TurnChecks } from "./turn-checks";
import { useTurnWords } from "./turn-words";

type Item = TurnChecks["kept"][number];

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
 * In the record a request ended with, opened, right under what it says and before any answer: the checks it left NG,
 * each drawn and opened as the checklist draws it, since they are what stands between the result and taking it.
 */
export function TurnNgChecks({ checks }: { checks: TurnChecks }) {
  const { t } = useTurnWords();
  const list = useContext(ChecklistOf);
  if (!list || !checks.ng.length) return null;
  const tagged = madeMarked(list);
  return <div data-turn-ng className="mt-2 flex flex-col gap-1 rounded-md bg-well px-3 pt-2.5 pb-1 text-xs">
    <p className="m-0 font-semibold text-ink">{t("turns.checklist.turn.ngLabel", { n: checks.ng.length })}</p>
    <ul className="m-0 list-none p-0">{checks.ng.map(each => <CheckRow key={each.item.id} item={each.item} senders={list.senders} tagged={tagged} sent={each} inWell />)}</ul>
  </div>;
}

/**
 * In the record a request ended with, opened, after what it says: what it left still to check, what passed in it with
 * when and what was said, and, folded, what stayed passed from earlier requests without being checked again. What it
 * left NG stands above (TurnNgChecks).
 */
export function TurnCheckList({ checks }: { checks: TurnChecks }) {
  const { t } = useTurnWords();
  const [kept, setKept] = useState(false);
  const told = checks.unchecked.length + checks.ok.length > 0;
  if (!told && checks.ng.length && !checks.kept.length) return null;
  return <div data-turn-check-list className="mt-2 flex flex-col gap-2 rounded-md bg-well px-3 py-2.5 text-xs">
    <p className="m-0 font-semibold text-ink">{t("turns.checklist.turn.label")}</p>
    {told ? <ul className="m-0 flex list-none flex-col gap-2 p-0">
      {checks.unchecked.map(item => <Line key={item.id} item={item} status="unchecked" />)}
      {checks.ok.map(each => <Line key={each.item.id} item={each.item} status="ok" sent={each} />)}</ul>
      : !checks.ng.length && <p className="m-0 text-soft">{t("turns.checklist.turn.none")}</p>}
    {/* The fold and what it holds are one part of the well, so a closed fold takes no gap of its own; the button's
        height beyond its line reaches into the gaps around it rather than widening them. */}
    {checks.kept.length > 0 && <div className="flex flex-col">
      <button type="button" aria-expanded={kept} onClick={() => setKept(!kept)} className="relative -my-[calc((--spacing(7)-1lh)/2)] flex min-h-7 items-center gap-2 self-start text-left text-soft hover:text-ink narrow:-my-[calc((--spacing(11)-1lh)/2)] narrow:min-h-11">
        {t("turns.checklist.turn.kept", { n: checks.kept.length })}<DisclosureChevron open={kept} /></button>
      <DisclosureBody open={kept}><ul className="m-0 flex list-none flex-col gap-2 p-0 pt-2">{checks.kept.map(item => <Line key={item.id} item={item} status="ok" />)}</ul></DisclosureBody></div>}
  </div>;
}

/**
 * One check: its mark and words, and under them, for a result sent in the request, when and what was said on one line.
 * Only where that line is cut does the check open, on a press anywhere on it, to all of it; on a phone the press reaches
 * into the gaps around it rather than making the check taller.
 */
function Line({ item, status, sent }: { item: Item; status: CheckStatus; sent?: Result }) {
  const [open, setOpen] = useState(false), [cut, setCut] = useState(false);
  const opens = cut || open;
  const watch = useCallback((node: HTMLSpanElement | null) => { if (node && !open) return watchCut(node, setCut); }, [open]);
  const body = <>
    <CheckMark status={status} />
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="line-clamp-2 break-words text-ink">{item.text}</span>
      {sent && <SaidLine sent={sent} open={open} watch={watch} className="text-soft group-hover/note:text-ink" />}</span>
    {opens && <span className="flex h-lh flex-none items-center self-end"><DisclosureChevron open={open} /></span>}</>;
  return <li className="min-w-0">{opens
    ? <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="group/note relative flex w-full min-w-0 gap-2 text-left narrow:after:absolute narrow:after:inset-x-0 narrow:after:-inset-y-1 narrow:after:content-['']">{body}</button>
    : <div className="flex min-w-0 gap-2">{body}</div>}</li>;
}
