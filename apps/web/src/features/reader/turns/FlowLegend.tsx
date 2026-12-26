import { useId, type ReactNode } from "react";
import { HelpTip } from "@/components/ui/tip";
import { flowSizes } from "@/domain/turn-flow-layout";
import { FlowBar, FlowCap, FlowLiveDot, FlowPinch, FlowTransfer, WaitDots, WaitPattern, WORKING_INK, type FlowMark } from "./flow-marks";
import type { FlowColumn } from "./TurnFlowGraph";
import { SeatGlyph, useTurnWords } from "./turn-words";

const size = flowSizes.wide;
/** The box each shape is drawn in: its middle, the two ends of a bar, and the two lanes of what goes between them. */
const W = 32, H = 20, X = W / 2, Y = H / 2, TOP = size.bar / 2, BOTTOM = H - size.bar / 2;
const FROM = size.pitch * .21, TO = W - size.resultRadius;
const ROW = "flex min-w-0 items-center gap-2";
const RESULTS = [["adopted", "turns.took.adopted"], ["sentBack", "turns.took.fix"], ["dropped", "turns.took.dropped"],
  ["failed", "turns.legend.failed"]] as const satisfies readonly (readonly [FlowMark, string])[];

const drawn = (shape: ReactNode) => <svg aria-hidden width={W} height={H} className="flex-none">{shape}</svg>;

/** Who the marks over the timeline are, and what its lines and dots mean, each drawn with the graph's own shape. */
function FlowLegend({ columns, oldFirst }: { columns: readonly FlowColumn[]; oldFirst: boolean }) {
  const { t } = useTurnWords();
  const dots = useId();
  const later = oldFirst ? 1 : -1;
  // The end of a bar where its time starts, and where it ends: which is on top follows the timeline's order.
  const [start, end] = oldFirst ? [TOP, BOTTOM] : [BOTTOM, TOP];
  const bar = (props: { from?: number; to?: number; cap?: boolean; pinches?: readonly { y: number }[] }) =>
    <g style={WORKING_INK}><FlowBar x={X} from={start} to={end} later={later} size={size} {...props} /></g>;
  const transfer = (props: { sender?: number; recipient?: number; head?: boolean; question?: boolean; result?: FlowMark }) =>
    <FlowTransfer y={Y} size={size} pitch={size.pitch} {...props} />;
  const lines = [
    ["turns.legend.working", bar({})],
    ["turns.legend.waiting", <><defs><WaitPattern id={dots} size={size} /></defs>
      <g transform={`translate(${X} 1)`}><WaitDots first={0} last={3 * size.dotStep} size={size} pattern={dots} /></g></>],
    ["turns.legend.compacted", <>{bar({ pinches: [{ y: Y }] })}<g style={WORKING_INK}><FlowPinch x={X} y={Y} size={size} /></g></>],
    ["turns.legend.anew", <>{bar({ cap: true })}<FlowCap x={X} y={start} size={size} /></>],
    ["turns.legend.live", <>{bar({ to: Y })}<FlowLiveDot x={X} y={Y} /></>],
    ["turns.legend.handover", transfer({ sender: FROM, recipient: TO })],
    ["turns.legend.report", transfer({ sender: FROM, recipient: TO, head: true })],
    ["turns.legend.question", transfer({ sender: FROM, recipient: TO, head: true, question: true })],
    ["turns.legend.record", transfer({ recipient: X })],
  ] as const;
  return <div data-flow-legend className="flow-legend flex flex-col gap-0.5">
    <div className="font-semibold text-muted">{t("turns.legend.seats")}</div>
    {columns.map(({ seat, number, label }) => <div key={seat.key} className={ROW}>
      <span className="flex h-5 w-8 flex-none items-center justify-center font-semibold text-soft tabular-nums **:data-icon:size-3"><SeatGlyph role={seat.role} number={number} /></span>
      <span className="min-w-0 truncate">{label}</span>
    </div>)}
    <div className="mt-1 border-t border-line pt-1 font-semibold text-muted">{t("turns.legend.lines")}</div>
    {lines.map(([key, shape]) => <div key={key} className={ROW}>{drawn(shape)}<span>{t(key)}</span></div>)}
    {RESULTS.map(([result, key]) => <div key={result} className={ROW}>
      {drawn(transfer({ recipient: X, result }))}<span className="first-letter:uppercase">{t(key)}</span>
    </div>)}
  </div>;
}

/** The mark (ⓘ) beside the marks over the timeline: a press opens what they and its lines mean. */
export function FlowLegendHelp(props: { columns: readonly FlowColumn[]; oldFirst: boolean }) {
  const { t } = useTurnWords();
  return <HelpTip label={t("turns.legend.label")} align="start" trigger={{ "data-flow-legend-open": true }}><FlowLegend {...props} /></HelpTip>;
}
