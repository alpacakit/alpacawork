import { analysisWorkContents, analysisWorkParts } from "@alpacawork/contract/analysis";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { duration, format, share } from "./format";
import { tip } from "./parts";
import type { TraceView } from "./contract";

type Work = TraceView["work"];
type Cell = Work["cells"][number];
type Measure = "ms" | "tokens";
type Counter = keyof Work["tokens"];

const COUNTERS = ["input", "cacheRead", "cacheWrite", "output"] as const satisfies readonly Counter[];
/** A cell's amount in a measure: its time, or its four token counters together. */
const amountOf = (cell: Cell, measure: Measure) => measure === "ms" ? cell.ms : COUNTERS.reduce((sum, key) => sum + cell.tokens[key], 0);
/** The tokens of all four counters in one field of the reconciliation. */
const tokensIn = (work: Work, field: keyof Work["tokens"]["input"]) => COUNTERS.reduce((sum, key) => sum + work.tokens[key][field], 0);

const PART_LOOKS: Record<typeof analysisWorkParts[number], string> = { work: "bg-working", check: "bg-done", fix: "bg-reworked" };
const CONTENT_LOOKS: Record<typeof analysisWorkContents[number], string> = {
  read: "bg-working", write: "bg-turn", test: "bg-done", delegate: "bg-new", between: "bg-rest",
};
/** What could not be split: drawn hatched, after the parts, so it reads as the rest and not as a part. */
const UNSPLIT = "bg-[repeating-linear-gradient(135deg,var(--color-rule)_0_3px,transparent_3px_6px)]";

/**
 * Where the AI's time and tokens went in the task and those under it (`work` of `analysis trace`): by part (work, check,
 * fix, from the checklist's results) and by content (read, write, test, delegate, between steps, from the steps). Each
 * axis is one bar per measure with what could not be split as its own hatched end; an axis with nothing recorded to split
 * by says so instead of drawing everything as one part.
 */
export function WorkSplit({ work }: { work: Work }) {
  const { t } = useTranslation("analysis");
  if (!work.runs.counted) return null;
  const parts = work.checklist ? analysisWorkParts.map(part => [part, PART_LOOKS[part], (cell: Cell) => cell.part === part] as const) : null;
  const contents = analysisWorkContents.map(content => [content, CONTENT_LOOKS[content], (cell: Cell) => cell.content === content] as const);
  const stepsKept = work.runs.withSteps > 0, observed = work.runs.observed > 0;
  // What no cell holds: the time is all in cells; the tokens not placed stand as unsplit at the end of each bar.
  const rest = { ms: 0, tokens: tokensIn(work, "unallocated") + tokensIn(work, "unknownUnallocated") };
  return <section data-work-split="" className="mt-8">
    <h3 className="mb-1 text-heading font-semibold">{t("split.title")}</h3>
    <p className="mb-3 text-xs text-soft">{t("split.note")}</p>
    <Axis name={t("split.parts")} cells={work.cells} rest={rest} keys={parts} prefix="split.part"
      missing={{ ms: parts ? null : t("split.noChecklist"), tokens: parts ? null : t("split.noChecklist") }} />
    <Axis name={t("split.contents")} cells={work.cells} rest={rest} keys={contents} prefix="split.content"
      missing={{ ms: null, tokens: null }} />
    <ul className="mt-2 space-y-0.5 text-xs text-soft">
      {/* Without steps or per-call tokens the amounts still stand, all of them unsplit, and the note says why. */}
      {!stepsKept && <li>{t("split.noSteps")}</li>}
      {!observed ? <li>{t("split.noCalls")}</li>
        : work.runs.counted > work.runs.observed && <li>{t("split.unobserved", { count: work.runs.counted - work.runs.observed })}</li>}
      {work.runs.unknownTotal > 0 && <li>{t("split.unknownTotal", { count: work.runs.unknownTotal,
        tokens: format("tokens", tokensIn(work, "unknownPlaced") + tokensIn(work, "unknownUnallocated")) })}</li>}
      {work.runs.exceeded > 0 && <li>{t("split.exceeded", { count: work.runs.exceeded, tokens: format("tokens", tokensIn(work, "observedExcess")) })}</li>}
    </ul>
  </section>;
}

/**
 * One axis: a bar for time and one for tokens, each its keys in order and what could not be split at the end, with the
 * values written under it; a measure with nothing to split by says why ("no record").
 */
function Axis({ name, cells, rest: unplaced, keys, prefix, missing }: {
  name: string; cells: Cell[]; rest: Record<Measure, number>; prefix: string; missing: Record<Measure, string | null>;
  keys: readonly (readonly [string, string, (cell: Cell) => boolean])[] | null;
}) {
  const { t } = useTranslation("analysis");
  const bar = (measure: Measure) => {
    const write = measure === "ms" ? duration : (value: number) => format("tokens", value);
    const label = t(measure === "ms" ? "task.time" : "task.tokens");
    const whole = cells.reduce((sum, cell) => sum + amountOf(cell, measure), 0) + unplaced[measure];
    if (missing[measure] || !keys) return <Row label={label}><p className="text-xs text-soft">{missing[measure]}</p></Row>;
    const sums = keys.map(([key, look, pick]) => ({ key, look, value: cells.filter(pick).reduce((sum, cell) => sum + amountOf(cell, measure), 0) }));
    // The cells sum to what was placed, so the rest is what no key holds: unplaced tokens, and cells of no part or content.
    const rest = whole - sums.reduce((sum, each) => sum + each.value, 0);
    const shown = [...sums.map(each => ({ ...each, name: t(`${prefix}.${each.key}`) })), { key: "unsplit", look: UNSPLIT, value: rest, name: t("split.unsplit") }]
      .filter(each => each.value > 0);
    if (!whole) return <Row label={label}><p className="text-xs text-soft">{t("split.none")}</p></Row>;
    return <Row label={label}>
      <div className="flex h-3 overflow-hidden rounded-xs bg-hover">{shown.map(each =>
        <i key={each.key} data-tip-tap="" style={{ width: `${each.value / whole * 100}%` }} className={cn("block h-full", each.look)}
          {...tip(`${each.name}${t("sep")}${write(each.value)}${t("sep")}${share(each.value / whole)}`)} />)}</div>
      <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted">{shown.map(each =>
        <li key={each.key} className="inline-flex items-center whitespace-nowrap">
          <span aria-hidden className={cn("me-1 inline-block size-2 rounded-[2px]", each.look)} />{each.name}
          <b className="ms-1 font-semibold text-ink tabular-nums">{write(each.value)}</b><span className="ms-1 text-soft">{share(each.value / whole)}</span>
        </li>)}</ul>
    </Row>;
  };
  return <div className="mb-4">
    <h4 className="mb-1 text-xs font-normal text-soft">{name}</h4>
    {bar("ms")}
    {bar("tokens")}
  </div>;
}

const Row = ({ label, children }: { label: string; children: React.ReactNode }) =>
  <div className="mb-2 grid grid-cols-[6rem_minmax(0,1fr)] items-start gap-x-3 narrow:grid-cols-1">
    <span className="text-xs text-muted">{label}</span><div className="min-w-0">{children}</div>
  </div>;
