import type { Flow, FlowEnd } from "@/domain/flow";
import { handOverOf, handOverOpen } from "@/domain/history-rows";
import { handedUp, type FeedTurn, type RailPlace } from "@/domain/history-turns";
import { sameLanes, threadLanes, type LaneAct, type LaneInk, type RowLanes } from "./lanes";

/**
 * History's three lanes, left to right: you, the Coordinator, and the open Task's side. Its owner, its members, and
 * the child, parent and other Tasks whose rows stand in its History all stand on the third: who each is, its row's head says.
 */
export const FEED_LANES = 3;
export const laneOf = (end: FlowEnd): number => end.party === "you" ? 0 : end.party === "coordinator" ? 1 : 2;
const inkOf = (end: FlowEnd): LaneInk => end.party === "you" ? "you" : end.party === "coordinator" ? "coordinator" : "task";

/** One turn as History draws it: its places newest first (turnRail), and whether the card of the work going on is its work. */
export type LaneTurn = Pick<FeedTurn, "key" | "passed"> & { places: readonly RailPlace[]; carded: boolean };
export type LaneDay = { key: string; turns: readonly LaneTurn[] };
export type FeedRowLanes = RowLanes<LaneInk>;
/** What draws nothing but each lane's faint line: a row outside every turn. */
export const NO_LANES: FeedRowLanes = { dot: null, through: [], into: [], arrives: null, out: null, stay: null, bands: [] };

/** The key a place's lines are kept under: its row's, its turn's work, or its turn's divider. */
export const placeKey = (turn: string, place: RailPlace) => place.row ? place.row.key : workKey(turn);
export const workKey = (turn: string) => `work:${turn}`;
export const headKey = (turn: string) => `head:${turn}`;
export const dayKey = (day: string) => `day:${day}`;

const questionKey = (taskId: string, id: string) => `${taskId}:${id}`;

/**
 * The lines every row and every turn's divider of History draws (threadLanes), from the turns newest first as they
 * are drawn. Who took up what a row handed over:
 * - the row right above it in its turn, when that is whose it was handed to (turnRail's `hands`);
 * - a question's answer, wherever it stands, across the dividers between: your words that answered it, or the
 *   answer's own row;
 * - what was handed to the Task (a request the Coordinator passed on, your confirmation): the next thing the Task did
 *   in that turn, its work or the card of the work going on. More asked while it works joins that line.
 * A party goes on along its own lane to its next row when that stands right above it in its turn. A question that was
 * let go, and an answer nobody received, were taken up by no one (`open`).
 */
export function feedLanes(days: readonly LaneDay[], self: Flow): Map<string, FeedRowLanes> {
  type Act = LaneAct<LaneInk> & { key: string; turn: string; place: RailPlace | null; flow?: Flow };
  type Answer = { at: number; words?: string; request: boolean };
  const acts: Act[] = [], positions = new Map<string, number>(), answered = new Map<string, Answer>();
  const divider = (key: string, turn = "") => acts.push({ key, turn, place: null, lane: null, ink: "task" });
  for (const day of [...days].reverse()) {
    for (const turn of [...day.turns].reverse()) {
      const passedFrom = new Map([...turn.passed].flatMap(([words, passed]) => passed.map(row => [row.key, words] as const)));
      for (let each = turn.places.length - 1; each >= 0; each--) {
        const place = turn.places[each]!, flow = place.row?.flow ?? self;
        const lane = laneOf(flow.from), to = flow.to ? laneOf(flow.to) : lane;
        const report = place.row?.report, key = placeKey(turn.key, place);
        if (place.part === "record" && report?.answers && (report.kind === "answer" || report.kind === "request")) {
          const question = questionKey(report.taskId, report.answers), was = answered.get(question);
          if (!was || was.request && report.kind === "answer")
            answered.set(question, { at: acts.length, words: passedFrom.get(key), request: report.kind === "request" });
        }
        positions.set(key, acts.length);
        acts.push({ key, turn: turn.key, place, flow, lane, ...to !== lane ? { to } : {},
          ink: place.part === "work" && turn.carded ? "live" : inkOf(flow.from),
          ...place.row && handOverOpen(place.row) ? { open: true } : {} });
      }
      divider(headKey(turn.key), turn.key);
    }
    divider(dayKey(day.key));
  }
  acts.forEach((act, at) => {
    const above = acts[at + 1];
    if (!act.place || !act.flow || !above) return;
    const beside = above.turn === act.turn && above.place && above.flow ? above.flow : null;
    if (beside && handedUp({ from: act.flow.from, to: act.flow.from }, beside)) act.next = at + 1;
    if (act.to === undefined || act.open) return;
    const report = act.place.row?.report, handed = report && handOverOf(report);
    if (report && handed === "answer") {
      const reply = answered.get(questionKey(report.taskId, report.id));
      const words = reply?.words ? positions.get(reply.words) : undefined;
      const answer = words !== undefined && acts[words]!.lane === act.to ? words : reply?.at;
      if (answer !== undefined && answer > at && acts[answer]!.lane === act.to) act.taken = answer;
    } else if (beside && act.place.hands && handedUp(act.flow, beside)) {
      act.taken = at + 1;
    } else if (handed === "receiver") {
      // Work has an address: another seat sharing its lane is not a receiver.
      for (let later = at + 1; later < acts.length && acts[later]!.turn === act.turn; later++) {
        const receiver = acts[later]!.flow;
        if (receiver && handedUp(act.flow, receiver)) { act.taken = later; break; }
      }
    }
  });
  const rows = threadLanes(acts);
  return new Map(acts.map((act, at) => [act.key, rows[at]!]));
}

/** The same lines as the same objects: a row whose lines did not change is handed what it drew, and is not drawn again. */
export function keptLanes(now: Map<string, FeedRowLanes>, held: Map<string, FeedRowLanes>): Map<string, FeedRowLanes> {
  for (const [key, row] of now) { const was = held.get(key); if (was && sameLanes(was, row)) now.set(key, was); }
  return now;
}
