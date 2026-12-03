import { useTranslation } from "react-i18next";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { useViewStore } from "@/state/view-store";
import { cn } from "@/lib/utils";
import { useChecks, useNear } from "./data";
import { dayIn, dayLabel, duration, format } from "./format";
import { ReadPart, Section, tip, useChoices, useReadSet } from "./parts";
import type { ChecksView } from "./contract";
import type { ChangeMark } from "./rows";
import type { Span } from "./place";

type CheckRow = ChecksView["rows"][number];

/**
 * The checks over the span (`analysis checks`), each as one row: its words, what to fix about it in one line when its
 * counts say so, then how often tasks used it, what checking and fixing it cost, how often it stopped a result before
 * submission (NG) and let one through. Read when it comes near the screen. A check can be marked, and its changes in the
 * catalog then stand on the trend charts above.
 */
export function Checks({ span, root, live }: { span: Span; root: HTMLElement | null; live: boolean }) {
  const { t } = useTranslation("analysis");
  const project = useViewStore(state => state.project);
  const [near, wanted] = useNear(root);
  const read = useChecks(project, span, live && wanted);
  const set = useReadSet("checks", [read]);
  return <div ref={near} data-checks=""><Section title={t("checks.title")}>
    <ReadPart set={set} skeleton={<RegionSkeleton shape="analysisRows" />}>{([view]) => <Body view={view as ChecksView} />}</ReadPart>
  </Section></div>;
}

function Body({ view }: { view: ChecksView }) {
  const { t } = useTranslation("analysis");
  // The catalog's checks stand even when no task used them in the span (used 0 times), so they can still be marked.
  if (!view.rows.length) return <p className="text-soft">{t("checks.none")}</p>;
  return <>
    <p className="mb-3 text-xs text-soft">{t("checks.note", { count: view.minUses })}</p>
    <ul className="divide-y divide-rule border-y border-rule">{view.rows.map(row => <Row key={row.check ?? ""} row={row} zone={view.head.timeZone} />)}</ul>
    <p className="mt-2 text-xs text-muted">{[t("checks.tasks", { count: view.tasks.checked }), t("checks.unlinked", { count: view.tasks.unlinked }),
      t("checks.unrelated", { count: view.tasks.unrelated })].join(t("sep"))}</p>
  </>;
}

function Row({ row, zone }: { row: CheckRow; zone: string }) {
  const { t } = useTranslation("analysis");
  const marked = useChoices(state => row.check !== null && state.markedChecks.includes(row.check));
  const choose = useChoices(state => state.choose);
  const toggle = () => {
    if (row.check === null) return;
    const now = useChoices.getState().markedChecks;
    choose({ markedChecks: marked ? now.filter(each => each !== row.check) : [...now, row.check] });
  };
  const ms = row.cost.check.ms + row.cost.fix.ms, tokens = row.cost.check.tokens + row.cost.fix.tokens;
  const name = row.check === null ? t("checks.own") : row.text ?? row.check;
  const counts = [
    t("checks.uses", { count: row.uses, tasks: row.tasks }),
    t("checks.caught", { count: row.caught }),
    t("checks.passed", { count: row.passed }),
    ms || tokens ? t(row.cost.shared ? "checks.costShared" : "checks.cost", { time: duration(ms), tokens: format("tokens", tokens) }) : t("checks.noCost"),
    ...row.cost.outputChars ? [t("checks.output", { chars: format("plain", row.cost.outputChars) })] : [],
    ...row.excluded ? [t("checks.excluded", { count: row.excluded })] : [],
    ...row.late ? [t("checks.late", { count: row.late })] : [],
    ...row.missing ? [t("checks.missing", { count: row.missing })] : [],
    ...row.more ? [t("checks.more", { count: row.more })] : [],
  ];
  // What the check's cost is set against: the rounds after the first review in the tasks that used it, and the share of
  // those tasks reworked before and after the day it was added to the catalog.
  const later = row.laterRounds.ms || row.laterRounds.tokens
    ? t("checks.laterRounds", { time: duration(row.laterRounds.ms), tokens: format("tokens", row.laterRounds.tokens) }) : null;
  const ratio = (side: { tasks: number; reworked: number; scope: "folder" | "project" }) =>
    t("checks.ratio", { reworked: side.reworked, count: side.tasks, scope: t(`checks.scope.${side.scope}`) });
  const comparison = row.comparison && t("checks.comparison", { day: dayLabel(dayIn(row.comparison.at, zone)),
    before: ratio(row.comparison.before), after: ratio(row.comparison.after) });
  // A global check, per project that used it: the results under the project's own words before it was promoted, and
  // under the global words after (split by the definition each item copied, not by when the project began to follow).
  const side = (counts: NonNullable<CheckRow["global"]>["projects"][number]["before"]) => t("checks.global.side", {
    firstNg: counts.results ? `${counts.firstNg}/${counts.results}` : "—", passed: counts.passed,
    cost: counts.cost.ms || counts.cost.tokens ? `${duration(counts.cost.ms)}${t("sep")}${format("tokens", counts.cost.tokens)}` : t("checks.global.noCost"),
    count: counts.uses });
  // The diagnoses come most pressing first; the row says that one, so each row stays one line of what to fix.
  const found = row.diagnoses[0];
  return <li data-check-row={row.check ?? ""} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-2 py-2.5">
    <span className="pt-0.5">{row.check !== null &&
      <input type="checkbox" checked={marked} onChange={toggle} className="size-4 accent-ink"
        {...tip(t("checks.mark", { name }))} />}</span>
    <div className="min-w-0">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span dir="auto" className="font-semibold">{name}</span>
        {row.path && <span className="text-xs text-soft">{row.path}</span>}
        {row.global && <span className="text-xs text-soft">{t("checks.global.tag")}</span>}
        {row.deleted && row.check !== null && <span className="text-xs text-soft">{t("checks.deleted")}</span>}
      </p>
      {found && <p className={cn("text-base", found === "passed-through" ? "text-error" : "text-ink")}>{t(`checks.diagnosis.${found}`)}</p>}
      <p className="text-xs text-muted tabular-nums">{counts.join(t("sep"))}</p>
      {(later || comparison) && <p className="text-xs text-soft tabular-nums">{[later, comparison].filter(Boolean).join(t("sep"))}</p>}
      {row.global && row.global.projects.length > 0 && <ul data-check-global="" className="mt-1 text-xs text-soft tabular-nums">
        {row.global.projects.map(each => <li key={each.project} className={cn(each.passedAfterGlobal && "text-error")}>
          {t("checks.global.project", { project: each.project, before: side(each.before), after: side(each.after) })}</li>)}
      </ul>}
    </div>
  </li>;
}

/** The marked checks' changes in the catalog over the span, as the trend charts' marks (`changes` of `analysis checks`). */
export function useCheckMarks(span: Span, live: boolean, zone: string): ChangeMark[] {
  const { t } = useTranslation("analysis");
  const marked = useChoices(state => state.markedChecks);
  const project = useViewStore(state => state.project);
  const read = useChecks(project, span, live && marked.length > 0);
  const view = read.isPlaceholderData ? undefined : read.data;
  if (!view || !marked.length) return [];
  const names = new Map(view.rows.map(row => [row.check, row.text ?? row.check ?? ""]));
  return view.changes.filter(change => marked.includes(change.check)).map(change => ({ day: dayIn(change.at, zone),
    words: [t(`checks.change.${change.kind}`, { name: names.get(change.check) ?? change.check })] }));
}
