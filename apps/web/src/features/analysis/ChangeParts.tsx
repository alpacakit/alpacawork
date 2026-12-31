import type { ChangeComparison, ChangeResult, ChangeSide, SettingKind } from "@alpacawork/contract/change-results";
import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DisclosureBody, InlineDisclosureMark } from "@/components/ui/disclosure";
import { useFirstWait, useReadLine } from "@/components/ui/read-line";
import { Tag } from "@/components/ui/tag";
import { useOfflineShown } from "@/data/reach";
import { FieldDiffList } from "@/features/change-history/FieldDiffList";
import { formatActor } from "@/features/change-history/format";
import { useViewStore } from "@/state/view-store";
import { useChangeTitle } from "./change-words";
import { useChangeResult, useChangesOf } from "./data";
import { PageTail, TaskLink } from "./DetailRows";
import { format, instant, waitDuration } from "./format";
import { KeptDisclosure, useKept } from "./kept";
import { setFilters } from "./open";
import { LinkButton, Rate, SectionSkeleton, SubTitle } from "./OverviewParts";
import { cn } from "@/lib/utils";
import { LINED_ROW, OpenMark, PRESS_ROW, ReadPart } from "./parts";
import type { Span } from "./place";

/** The changes of one setting in the days, each opened in its place. */
export function ChangesOf({ project, span, kind, target }: { project: string | null; span: Span; kind: SettingKind; target: string }) {
  const { t } = useTranslation("analysis");
  const read = useChangesOf(project, span, kind, target);
  return <ReadPart reads={[read]} skeleton={<SectionSkeleton shape="analysisRows" />}>{([data]) => {
    const pages = (data as NonNullable<typeof read.data>).pages;
    const { total, head } = pages[0]!, changes = pages.flatMap(page => page.changes);
    return total ? <><ChangeLines sameSetting changes={changes} zone={head.timeZone} /><PageTail query={read} total={total} shown={changes.length} /></>
      : <p className="text-sm text-muted">{t("changes.none")}</p>;
  }}</ReadPart>;
}

/** Changes of settings, each with its result; a press opens it in its place, whatever others are open (`open`: from the start). Changes of the `sameSetting` leave its name to the heading. */
export function ChangeLines({ changes, zone, sameSetting = false, open = false }: { changes: ChangeResult[]; zone: string; sameSetting?: boolean; open?: boolean }) {
  return <ul>{changes.map(change => <ChangeLine key={change.id} change={change} zone={zone} named={!sameSetting} initial={open} />)}</ul>;
}

function ChangeLine({ change, zone, named, initial }: { change: ChangeResult; zone: string; named: boolean; initial: boolean }) {
  const { t } = useTranslation("analysis");
  const title = useChangeTitle();
  // One come to by its own link stands open each time; the others are found as they were left.
  const own = useState(true), kept = useKept(`change:${change.id}`, false), [open, setOpen] = initial ? own : kept;
  const id = useId(), reason = saidReason(change)?.reason;
  const read = useChangeResult(useViewStore(state => state.project), change.id, open), offline = useOfflineShown();
  const line = useReadLine(open, useFirstWait(open, read.data !== undefined || read.isError || offline));
  return <li className="border-t border-line first:border-t-0">
    <button type="button" data-change={change.id} aria-expanded={open} aria-busy={line.busy || undefined} aria-controls={id} onClick={() => setOpen(!open)}
      className={cn("block py-2", LINED_ROW)}>
      <span className="flex justify-between gap-2 text-xs text-soft"><span>{instant(change.lastAt, zone)}{named && <span className="ms-3">{t(`changes.kind.${change.kind}`)}</span>}
        {change.edits.length > 1 && <span className="ms-3">{t("changes.edits", { count: change.edits.length })}</span>}</span><InlineDisclosureMark open={open} busy={line.waited} /></span>
      {named && <span dir="auto" className="block font-medium [overflow-wrap:anywhere]">{title(change)}</span>}
      {reason?.status === "recorded" && <span dir="auto" className={cn("text-sm text-soft [overflow-wrap:anywhere]", !line.shown && "line-clamp-2")}>{reason.text}</span>}
      {change.measures.map(({ id: measure, comparison }) => <span key={measure} className="mt-0.5 block text-sm"><Result kind={change.kind} measure={measure} comparison={comparison} /></span>)}
    </button>
    <DisclosureBody id={id} open={line.shown} release swap=""><div className="border-s-2 border-line ps-3 pb-4"><ChangeDetail change={change} zone={zone} read={read} /></div></DisclosureBody>
  </li>;
}

/** The edit whose reason stands for the change on its line: the last that has one. Opened, the line says it whole, so what it opens says the others' only. */
const saidReason = (change: ChangeResult) => change.edits.filter(edit => edit.reason.status === "recorded").at(-1);

const of = (side: ChangeSide) => <Rate part={side.positive} whole={side.counted} />;

/** The sides of a change with too few cases to compare whose own share still can be told. */
const toldSides = ({ before, after }: Extract<ChangeComparison, { state: "too-few" }>) =>
  ([["before", before], ["after", after]] as const).filter(([, side]) => side.share !== null);

/** One measure of a change in one line: before and after, or why there is nothing to compare. */
function Result({ kind, measure, comparison }: { kind: ChangeResult["kind"]; measure: ChangeResult["measures"][number]["id"]; comparison: ChangeComparison }) {
  const { t } = useTranslation("analysis");
  const name = t(`changes.measure.${measure}`);
  if (comparison.state === "compared") {
    const { before, after, difference } = comparison;
    // A stricter check gets fewer OKs without the work being worse, so its direction is neither good nor bad.
    const tone = difference === "unclear" || kind === "check" ? "neutral-tint" : difference === "higher" ? "ok-tint" : "ng-tint";
    // Where the page is narrow the verdict ends the name's line and the numbers take the next, whatever the length of the name.
    return <span className="flex flex-wrap items-center gap-x-2 tabular-nums @max-pane-sm/analysis:justify-between"><span>{name}</span><span className="@max-pane-sm/analysis:order-1 @max-pane-sm/analysis:basis-full">{of(before)} → {of(after)}</span><Tag tone={tone}>{t(`changes.difference.${difference}`)}</Tag></span>;
  }
  if (comparison.state === "too-few") {
    const counts = { before: comparison.before.counted, after: comparison.after.counted };
    return <><span className="block text-soft">{comparison.cause === "waiting" ? t("changes.waiting", { time: waitDuration(comparison.readyInMs), ...counts }) : t(`changes.few.${comparison.cause}`, counts)}</span>
      {toldSides(comparison).map(([side, cases]) => <span key={side} className="block tabular-nums">{t(`changes.side.${side}`)}{t("sep")}{name} {of(cases)}</span>)}</>;
  }
  const side = comparison.cause === "new" ? comparison.after : comparison.cause === "removed" ? comparison.before : null;
  return <span className="text-soft">{t(`changes.alone.${comparison.cause}`)}{side && side.counted > 0 && <>{t("sep")}{name} {of(side)}</>}</span>;
}

const NOT_COUNTED = ["open", "straddled", "unknownVersion", "noResult", "bypassed"] as const;

function ChangeDetail({ change, zone, read }: { change: ChangeResult; zone: string; read: ReturnType<typeof useChangeResult> }) {
  const { t } = useTranslation("analysis"), { t: words } = useTranslation("changes");
  const windows = change.measures.flatMap(({ id, comparison }) => "before" in comparison ? [{ id, sides: [["before", comparison.before], ["after", comparison.after]] as const }] : []);
  return <div className="text-sm">
    {windows.map(({ id, sides }) => {
      const line = (key: string, label: string, value: (side: ChangeSide) => ReactNode) => <tr key={key} className="align-baseline">
        <th scope="row" className="py-0.5 text-start font-normal text-soft">{label}</th>
        {sides.map(([name, side]) => <td key={name} className="py-0.5 ps-3 text-end tabular-nums">{side ? value(side) : "—"}</td>)}</tr>;
      return <table key={id} className="mt-4 w-full max-w-140">
        <thead><tr className="align-baseline"><td />{sides.map(([name, side]) => <th key={name} scope="col" className="ps-3 pb-1 text-end font-medium">{t(`changes.side.${name}`)}
          {side && <span className="block text-xs font-normal whitespace-nowrap text-soft">{instant(side.from, zone)} –<br />{instant(side.to, zone)}</span>}</th>)}</tr></thead>
        <tbody>{line(id, t(`changes.measure.${id}`), of)}
          {NOT_COUNTED.map(key => sides.some(([, side]) => side && side[key] > 0) && line(key, t(`changes.notCounted.${key}`), side => side[key]))}</tbody>
      </table>;
    })}
    <ReadPart reads={[read]} skeleton={<SectionSkeleton shape="analysisRows" />}>{([data]) => {
      const { editChanges, otherChanges } = (data as NonNullable<typeof read.data>).pages[0]!;
      return <>
        <SubTitle className="mt-4">{t("changes.what")}</SubTitle>
        {change.edits.map(edit => {
          const changes = editChanges?.find(each => each.edit === edit.id)?.changes;
          return <div key={edit.id} className="mb-3">
            <p className="text-xs text-soft">{instant(edit.at, zone)}<span className="ms-3">{formatActor(edit.actor, words)}</span></p>
            {edit.reason.status === "recorded" && edit !== saidReason(change) && <p dir="auto" className="[overflow-wrap:anywhere]">{edit.reason.text}</p>}
            {changes ? <FieldDiffList changes={changes} /> : <p className="text-muted">{t("changes.notRecorded")}</p>}
            {edit.task && <TaskLink task={edit.task}><span>{t("changes.task")}</span></TaskLink>}
          </div>;
        })}
        {change.kind === "model-rule" && <LinkButton onClick={() => setFilters({ change: undefined }, "model")}>{t("trend.compareModels")}</LinkButton>}
        {!!otherChanges?.length && <div className="mt-3"><KeptDisclosure name={`others:${change.id}`} summary={t("changes.others")} count={format("tasks", otherChanges.length)}><OtherChanges zone={zone} rows={otherChanges} /></KeptDisclosure></div>}
      </>;
    }}</ReadPart>
  </div>;
}

type Other = NonNullable<NonNullable<ReturnType<typeof useChangeResult>["data"]>["pages"][number]["otherChanges"]>[number];
function OtherChanges({ rows, zone }: { rows: Other[]; zone: string }) {
  const { t } = useTranslation("analysis");
  return <ul>{rows.map(row => <li key={`${row.id} ${row.at}`}>
    <button type="button" onClick={() => setFilters({ change: row.id }, "change")} className={cn("flex min-h-9 items-baseline gap-x-3 py-1", PRESS_ROW)}>
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3"><span className="text-xs text-soft">{instant(row.at, zone)} {t(`changes.kind.${row.kind}`)}</span><span dir="auto" className="[overflow-wrap:anywhere]">{row.title}</span></span><OpenMark /></button></li>)}</ul>;
}
