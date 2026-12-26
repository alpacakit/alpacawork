import type { TurnHead, TurnJob, TurnSeat, TurnVerdict, TurnWork } from "@alpacawork/contract";
import { expect, test } from "vitest";
import { cardTurn, dialogueRows, endsAbove, feedTurns, meetAbove, handedUp, replyKey, standing, turnEnd, turnHolding, turnRail, listedSeats, seatOutcome, seatsOfWork, turnRows, waitingTurnForWork, workItems } from "../src/domain/history-turns";
import { namesRecipient, namesUnmetRecipient, type HistoryRow } from "../src/domain/history-rows";
import type { FeedTurn } from "../src/domain/history-turns";

const at = (minute: number) => `2030-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
const row = (key: string, minute: number, kind: string, turn?: { key: string; part: string }, more: object = {}) => ({ key, report: { key, id: key, kind, at: at(minute), text: key, taskId: "T1", ...(turn ? { turn } : {}), ...more },
  flow: { from: { party: "self" }, to: null }, name: { own: { party: "self" } }, older: [], sameTitle: false, outcome: null }) as unknown as HistoryRow;
const head = (version: string, number = 1): TurnHead => ({ number, from: at(0), to: null, seats: 1, tokens: null, version, live: false, reasons: [] });

test("a turn's records are its end, its work and what was asked; what waits on somebody is never folded into the work", () => {
  const rows = [row("done", 9, "review", { key: "t", part: "result" }), row("open", 8, "question", { key: "t", part: "work" }, { question: "open", pinned: true }),
    row("note", 7, "comment", { key: "t", part: "work" }), row("ask", 1, "request", { key: "t", part: "ask" }), row("alone", 0, "error")];
  const [turn, alone] = feedTurns(rows, new Map([["t", head("a")]]));
  expect([turn!.above, turn!.work, turn!.asks].map(list => list.map(each => each.key))).toEqual([["done", "open"], ["note"], ["ask"]]);
  expect(alone).toMatchObject({ key: "alone", head: null });
});

test("your words and the Coordinator's reply stand outside the work, and what was only passed on stands under your words", () => {
  const words = row("w", 1, "dialogue", { key: "w", part: "ask" }), reply = row("w:reply", 1, "dialogue", { key: "w", part: "ask" }, { replyTo: "w" });
  expect(feedTurns([reply, words], new Map())[0]).toMatchObject({ above: [], work: [], asks: [{ key: "w:reply" }, { key: "w" }] });
  const byCoordinator = { from: { party: "coordinator" }, to: { party: "self" } };
  const passedOn = { ...row("r", 4, "request", { key: "w", part: "covered" }, { answers: "q" }), flow: byCoordinator } as unknown as HistoryRow, other = row("o", 3, "request", { key: "w", part: "covered" }, { message: "unread" });
  const answer = { ...row("a", 2, "answer", { key: "w", part: "ask" }, { message: "w", answers: "q" }), flow: byCoordinator } as unknown as HistoryRow;
  const [turn] = feedTurns([passedOn, other, answer, reply, words], new Map([["w", head("1")]]));
  expect(turn!.asks.map(each => each.key)).toEqual(["w:reply", "w"]);
  // What passes on an answer that only passes them on stands under the words too.
  expect(turn!.passed.get("w")!.map(each => each.key)).toEqual(["r", "a"]);
  // One whose words are not held here stays with the work.
  expect(turn!.work.map(each => each.key)).toEqual(["o"]);
});

test("your words are an answer when what was passed on of them answers a question, and a request otherwise; nothing is told from the times", () => {
  const byCoordinator = { from: { party: "coordinator" }, to: { party: "self" } }, self = { from: { party: "self" }, to: null } as never;
  const passes = (key: string, kind: string, turn: string, more: object) => ({ ...row(key, 4, kind, { key: turn, part: kind === "answer" ? "ask" : "covered" }, more), flow: byCoordinator }) as unknown as HistoryRow;
  const rows = [
    // An answer: the Coordinator's answer record passes the words on, and its request carries that answer to the Task.
    passes("r", "request", "w", { answers: "q" }), passes("a", "answer", "w", { message: "w", answers: "q" }), row("w", 1, "dialogue", { key: "w", part: "ask" }),
    // A request: what was passed on answers nothing, though a question stands right before it.
    passes("s", "request", "v", { message: "v" }), row("v", 1, "dialogue", { key: "v", part: "ask" }), row("q", 0, "question", { key: "v", part: "result" }, { question: "q" }),
    // Words nothing was passed on of.
    row("u", 1, "dialogue", { key: "u", part: "ask" })];
  const said = feedTurns(rows, new Map(["w", "v", "u"].map(key => [key, head("1")]))).flatMap(turn => turnRail(turn, self, false))
    .flatMap(place => place.part === "record" ? [[place.row.key, place.passed, place.answers]] : []);
  expect(said).toEqual(expect.arrayContaining([["r", true, true], ["a", true, true], ["w", false, true], ["s", true, false], ["v", false, false], ["q", false, false], ["u", false, false]]));
  expect(said).toHaveLength(7);
});

test("words that answer a question and ask for more at once are an answer; each record passed on of them says what it is", () => {
  const byCoordinator = { from: { party: "coordinator" }, to: { party: "self" } }, self = { from: { party: "self" }, to: null } as never;
  const passes = (key: string, minute: number, kind: string, more: object) => ({ ...row(key, minute, kind, { key: "w", part: kind === "answer" ? "ask" : "covered" }, more), flow: byCoordinator }) as unknown as HistoryRow;
  const rows = [passes("more", 5, "request", { message: "w" }), passes("a", 4, "answer", { message: "w", answers: "q" }), row("w", 1, "dialogue", { key: "w", part: "ask" })];
  const said = feedTurns(rows, new Map([["w", head("1")]])).flatMap(turn => turnRail(turn, self, false)).flatMap(place => place.part === "record" ? [[place.row.key, place.answers]] : []);
  expect(said).toEqual([["more", false], ["a", true], ["w", true]]);
});

test("a History read again keeps the turns it did not change", () => {
  const read = (words: string) => [row("b", 5, "review", { key: "new", part: "result" }, { text: words }), row("a", 1, "review", { key: "old", part: "result" })];
  const before = feedTurns(read("one"), new Map([["new", head("1")], ["old", head("1")]]));
  const after = feedTurns(read("two"), new Map([["new", head("2")], ["old", head("1")]]), [], before);
  expect(after[1]).toBe(before[1]);
  expect(after[0]).not.toBe(before[0]);
});

const verdict = (code: TurnVerdict["code"], cause: TurnVerdict["cause"] = null): TurnVerdict => ({ code, cause, aspects: [], note: null, at: null, next: null, by: "asker", origin: "request" });
const job = (id: string, minute: number, more: Partial<TurnJob> = {}): TurnJob => {
  const request = { id: `q${id}`, at: at(minute), words: "", more: false, again: null, answers: null, asker: "o" };
  return { id, seat: "m", asker: "o", request, requests: [request], ending: null, report: { run: "R1", at: at(minute + 1), words: "", more: false, failure: null }, verdicts: [], runs: [], skills: [], mcp: [], conversation: [], placed: null, ...more };
};
const seat = (key: string, role: TurnSeat["role"], task = "T1"): TurnSeat => ({ key, role, task, title: null, agent: "a", modelId: "m", effort: null, agents: 1, ms: 0, tokens: null, skills: [], mcp: [], anew: 0, compacted: 0, aim: null });
const work = (jobs: TurnJob[], seats = [seat("o", "owner"), seat("m", "member")]): TurnWork => ({ version: "1", ms: 0, toResult: true, tokens: null, seats, jobs, notes: [], working: [], verdicts: [] });

test("reports sent back are followed to their end, and the end is not counted twice", () => {
  const back = verdict("fix", "shortfall"), follow = (to: string, end: "sentBack" | "adopted") => ({ job: to, later: false, end, at: at(3), last: { end: "adopted" as const, at: at(5) } });
  const outcome = seatOutcome(work([job("1", 1, { verdicts: [{ ...back, next: follow("2", "sentBack") }] }), job("2", 2, { verdicts: [{ ...back, next: follow("3", "adopted") }] }), job("3", 4, { verdicts: [verdict("adopted")] }), job("4", 6, { verdicts: [verdict("adopted")] }), job("5", 8)]), "m");
  expect(outcome).toMatchObject({ by: "asker", adopted: 1, reports: 5, back: { times: 2, jobs: 1, causes: [["shortfall", 2]], ends: [{ end: "adopted", count: 1 }] } });
});

test("a person's work says in one word where it stands now: a report sent back says where its fix got to, a later failure wins", () => {
  const back = (end: "working" | "adopted" | "sentBack" | "reported") => ({ ...verdict("fix"), next: { job: "2", later: false, end: "sentBack" as const, at: at(3), last: { end, at: at(5) } } });
  const failed = { failed: 1, afterFailure: null }, recovered = { failed: 1, afterFailure: at(4) };
  expect(standing(job("1", 1, { verdicts: [back("adopted")] }), null)).toBe("adopted");
  expect(standing(job("1", 1, { verdicts: [back("working")] }), null)).toBe("working");
  expect(standing(job("1", 1, { verdicts: [back("sentBack")] }), null)).toBe("sentBack");
  expect(standing(job("1", 1, { verdicts: [verdict("fix")] }), null)).toBe("back");
  expect(standing(job("1", 1, { verdicts: [back("reported")] }), null)).toBe("back");
  expect(standing(job("1", 1, { verdicts: [verdict("dropped")] }), null)).toBe("dropped");
  expect(standing(job("1", 1, { verdicts: [verdict("continue")] }), null)).toBeNull();
  expect(standing(job("1", 1, { report: { run: "R1", at: at(2), words: "", more: false, failure: { reason: "exit" } }, verdicts: [verdict("adopted")] }), null)).toBe("failed");
  expect(standing(job("1", 1, { verdicts: [verdict("adopted")] }), failed)).toBe("failed");
  expect(standing(job("1", 1, { verdicts: [verdict("adopted")] }), recovered)).toBe("adopted");
});

test("a failed Run says only that it failed; nothing recorded, nothing said", () => {
  const failed = job("1", 1, { report: { run: "R1", at: at(2), words: "", more: false, failure: { reason: "exit" } }, verdicts: [verdict("adopted")] });
  expect(seatOutcome(work([failed, job("2", 4)]), "m")).toMatchObject({ failed: 1, adopted: 0, afterFailure: at(5) });
  expect(seatOutcome(work([job("2", 4)]), "m")).toBeNull();
  expect(seatOutcome(work([job("2", 4, { verdicts: [verdict("continue")] })]), "m")).toBeNull();
});

test("a stopped execution adds no failure or report", () => {
  const stopped = job("1", 1, { report: null, ending: { run: "R1", at: at(4), outcome: { kind: "stopped", by: "you", started: true, replaced: false } } });
  const adopted = job("2", 5, { verdicts: [verdict("adopted")] });
  const result = work([stopped, adopted]);
  expect(seatOutcome(result, "m")).toMatchObject({ failed: 0, reports: 1, adopted: 1 });
  expect(workItems(result, [])[0]).toMatchObject({ key: stopped.id, at: at(4) });
});

test("a child's lines stand together, and what the jobs say is not said again as records", () => {
  const seats = [seat("o", "owner"), seat("c", "child", "T2"), seat("d", "child", "T3"), seat("c2", "child", "T2")];
  expect(listedSeats(work([], seats)).map(each => each.key)).toEqual(["o", "c", "c2", "d"]);
  const failure = (run: string) => row(`run:${run}:finished`, 4, "error", undefined, { author: { kind: "member", profileKey: "a" } });
  const items = workItems(work([job("1", 3, { report: { run: "R9", at: at(4), words: "", more: false, failure: { reason: "exit" } } })]), [row("note", 5, "comment"), failure("R9"), failure("R8")]);
  // The failure the job says is said once; a Run another took over from says its own.
  expect(items.map(item => item.key).sort()).toEqual(["1", "note", "run:R8:finished"]);
  expect(feedTurns([], new Map([["t", head("1")]]), [{ key: "q1", at: at(3), turn: "t" }])[0]).toMatchObject({ above: [], work: [], asks: [], told: ["q1"] });
});

test("the Coordinator that answered a child in the work has a line and its arrow, though nothing it asked opened the turn", () => {
  const answered = { ...row("answer", 5, "answer"), flow: { from: { party: "coordinator" }, to: { party: "child", taskId: "T2" } } } as unknown as HistoryRow;
  const drawn = seatsOfWork(work([], [seat("o", "owner"), { ...seat("c", "child"), task: "T2" }]), [answered]);
  const item = workItems(drawn, [answered])[0]!;
  expect(drawn.seats.find(each => each.key === item.seat)?.role).toBe("coordinator");
  expect(item.kind === "record" && drawn.seats.find(each => each.key === item.to)?.task).toBe("T2");
  // A turn that already has the Coordinator's line keeps it as it is.
  expect(seatsOfWork(drawn, [answered])).toBe(drawn);
});

test("a member's record stands on the lane of the member whose Run wrote it, or of the one member there is", () => {
  const note = (key: string, run?: string) => ({ ...row(key, 5, "comment", undefined, run ? { wroteIn: run } : {}), flow: { from: { party: "self", role: "member" }, to: null } }) as unknown as HistoryRow;
  const two = work([job("1", 3, { seat: "m", runs: ["R1"] }), job("2", 3, { seat: "n", runs: ["R2"] })], [seat("o", "owner"), seat("m", "member"), seat("n", "member")]);
  const seatOf = (value: TurnWork, records: HistoryRow[]) => workItems(value, records).filter(item => item.kind === "record").map(item => item.seat);
  // The Run names its member; with two members and no Run to go by, the record has no lane rather than a guessed one.
  expect(seatOf(two, [note("a", "R2"), note("b")])).toEqual(["n", null]);
  expect(seatOf(work([job("1", 3)]), [note("b")])).toEqual(["m"]);
});

test("a turn's records stand in time order, newest first, whatever part of the turn each is", () => {
  const rows = (keys: [string, number][]) => keys.map(([key, minute]) => row(key, minute, "report") as unknown as HistoryRow);
  const turn = { above: rows([["done", 13], ["error", 5]]), asks: rows([["again", 8], ["asked", 1]]) };
  expect(turnRows(turn).map(each => each.key)).toEqual(["done", "again", "error", "asked"]);
});

test("a row hands up only to the row above that wrote to whoever it went to, and a member's report does not end the turn", () => {
  const you = { party: "you" } as const, coordinator = { party: "coordinator", modelId: "m" } as const, owner = { party: "self", taskId: "T1", role: "owner" } as const;
  // Your words to the Coordinator, its instruction to the owner, the owner's report to you, and your confirmation.
  expect(handedUp({ from: you, to: { party: "coordinator" } }, { from: coordinator, to: owner })).toBe(true);
  expect(handedUp({ from: coordinator, to: { party: "self", taskId: "T1" } }, { from: owner, to: you })).toBe(true);
  expect(handedUp({ from: owner, to: you }, { from: you, to: owner })).toBe(true);
  // Two instructions in a row, a member's work under its owner's, and a row with no addressee hand nothing up.
  expect(handedUp({ from: coordinator, to: owner }, { from: coordinator, to: owner })).toBe(false);
  expect(handedUp({ from: coordinator, to: { ...owner, role: "member" } }, { from: owner, to: you })).toBe(false);
  expect(handedUp({ from: owner, to: null }, { from: you, to: owner })).toBe(false);
  const said = (key: string, minute: number, kind: string, from: object) => ({ ...row(key, minute, kind), flow: { from, to: null } }) as unknown as HistoryRow;
  const above = [said("confirm", 9, "confirm", you), said("later", 8, "report", owner), said("first", 7, "question", owner), said("member", 6, "report", { ...owner, role: "member" })];
  expect(turnEnd({ above })?.key).toBe("first");
  expect(turnEnd({ above: [above[0]!, above[3]!] })).toBeNull();
});

test("a turn's rail: the work embeds in the report it produced, stands above what it is of until one comes, and each says whether it handed on to what is above it", () => {
  const you = { party: "you" } as const, owner = { party: "self", taskId: "T1", role: "owner" } as const;
  const said = (key: string, minute: number, kind: string, from: object, to: object | null, part: string) =>
    ({ ...row(key, minute, kind, { key: "t", part }), flow: { from, to } }) as unknown as HistoryRow;
  const self = { from: owner, to: owner };
  const ask = said("ask", 1, "request", you, owner, "ask"), done = { ...said("done", 5, "report", owner, you, "result"), outcome: { kind: "confirmed", who: "you", at: at(6) } } as HistoryRow, confirm = said("confirm", 6, "confirm", you, owner, "after");
  const [ended] = feedTurns([confirm, done, ask], new Map([["t", head("a")]]));
  const rail = turnRail(ended!, self, true);
  // Your request hands up to the owner's report (which embeds the turn's work), and the report to your confirmation.
  expect(rail.map(place => place.row?.key ?? place.part)).toEqual(["confirm", "done", "ask"]);
  expect(rail.map(place => place.hands)).toEqual([false, true, true]);
  expect(rail[0]).toMatchObject({ verdicts: true, work: false });
  expect(rail[1]).toMatchObject({ verdicts: false, endAbove: true, work: true });
  // Until the report comes the work stands on the rail above your words, the owner's: your words hand it on.
  const [going] = feedTurns([ask], new Map([["t", head("b")]]));
  const standingRail = turnRail(going!, self, true);
  expect(standingRail.map(place => [place.row?.key ?? place.part, place.hands])).toEqual([["work", false], ["ask", true]]);
  // The work starts when it was asked for: the time of what handed it on.
  expect(standingRail[0]).toMatchObject({ part: "work", at: at(1) });
  // A turn that shows no work has no place for it.
  expect(turnRail(going!, self, false).map(place => place.row?.key)).toEqual(["ask"]);
});

test("a turn's rail: the work going on stands at the top, but below a question of its turn that waits on you, where it stays once it ends", () => {
  const you = { party: "you" } as const, owner = { party: "self", taskId: "T1", role: "owner" } as const;
  const said = (key: string, minute: number, kind: string, from: object, to: object | null, part: string, more: object = {}) =>
    ({ ...row(key, minute, kind, { key: "t", part }, more), flow: { from, to } }) as unknown as HistoryRow;
  const self = { from: owner, to: owner };
  const ask = said("ask", 1, "request", you, owner, "ask"), note = said("note", 3, "report", owner, you, "notice");
  const [going] = feedTurns([note, ask], new Map([["t", head("a")]]));
  expect(turnRail(going!, self, true, true).map(place => place.row?.key ?? place.part)).toEqual(["work", "note", "ask"]);
  const waiting = said("q", 5, "question", owner, you, "result", { currentWait: true });
  const [asking] = feedTurns([waiting, ask], new Map([["t", head("b")]]));
  expect(turnRail(asking!, self, true, true).map(place => place.row?.key ?? place.part)).toEqual(["q", "work", "ask"]);
  // Under what it produced first, as once it ends.
  const [after] = feedTurns([waiting, note, ask], new Map([["t", head("e")]]));
  expect(turnRail(after!, self, true, true).map(place => place.row?.key ?? place.part)).toEqual(["q", "note", "work", "ask"]);
  // This Task's own question to you says so on its record before the Task's turn does.
  const open = said("q", 5, "question", owner, you, "result", { question: "q", userQuestion: true });
  const [opened] = feedTurns([open, ask], new Map([["t", head("c")]]));
  expect(turnRail(opened!, self, true, true).map(place => place.row?.key ?? place.part)).toEqual(["q", "work", "ask"]);
  // A child's open question to this Task does not wait on you: the work stays at the top.
  const child = said("cq", 5, "question", { party: "child", taskId: "T2", role: "owner" }, owner, "result", { question: "cq", sourceTaskId: "T2" });
  const [childAsked] = feedTurns([child, ask], new Map([["t", head("g")]]));
  expect(turnRail(childAsked!, self, true, true).map(place => place.row?.key ?? place.part)).toEqual(["work", "cq", "ask"]);
  // Its turn is found by the question's key, though its rows were made again with the same words.
  const fresh = { ...waiting };
  const again = feedTurns([fresh, { ...ask }], new Map([["t", head("b")]]), [], [asking!]);
  expect(again[0]!.above.includes(fresh)).toBe(false);
  expect(turnHolding(again, fresh.key)?.key).toBe("t");
  // Once the work ends, it embeds inside the first result it produced instead of standing as a separate row.
  for (const [rows, embeddedKey] of [[[waiting, ask], "q"], [[waiting, note, ask], "note"]] as const) {
    const [ended] = feedTurns([...rows], new Map([["t", head("d")]]));
    const endedRail = turnRail(ended!, self, true);
    expect(endedRail.some(place => place.part === "work")).toBe(false);
    expect(endedRail.find(place => place.part === "record" && place.work)?.row?.key).toBe(embeddedKey);
  }
});

test("before History arrives, unplaced live work uses the active turn start to stay under its waiting question", () => {
  const question = row("q", 3, "question", undefined, { question: "q", userQuestion: true });
  const childQuestion = row("cq", 4, "question", undefined, { question: "cq", sourceTaskId: "T2" });
  const turns = feedTurns([childQuestion, question], new Map());
  // Waiting question asked after the turn started holds the unplaced card; a child's question to this Task does not.
  expect(waitingTurnForWork(turns, [childQuestion, question], at(1))).toBe("q");
  // An older waiting question from before a newer turn stays below the card.
  expect(waitingTurnForWork(turns, [childQuestion, question], at(4))).toBeNull();
  expect(waitingTurnForWork(turns, [childQuestion], at(1))).toBeNull();
  expect(waitingTurnForWork(turns, [childQuestion, question], null)).toBeNull();
});

test("a turn's rail: what was passed on of your words stands right above them, newest first, and the verdicts stand under what waits on you", () => {
  const you = { party: "you" } as const, coordinator = { party: "coordinator", modelId: "m" } as const, owner = { party: "self", taskId: "T1", role: "owner" } as const;
  const said = (key: string, minute: number, kind: string, from: object, to: object | null, more: object = {}) =>
    ({ ...row(key, minute, kind, undefined, more), flow: { from, to } }) as unknown as HistoryRow;
  const ask = said("ask", 1, "dialogue", you, { party: "coordinator" });
  const older = said("older", 2, "request", coordinator, owner), newer = said("newer", 3, "request", coordinator, owner);
  const first = said("first", 5, "report", owner, you), later = said("later", 9, "question", owner, you, { currentWait: true });
  const turn: FeedTurn = { key: "t", at: 0, head: head("c"), above: [later, first], work: [], asks: [ask], passed: new Map([["ask", [older, newer]]]), told: [] };
  const rail = turnRail(turn, { from: owner, to: owner }, true);
  // The reply's row stands from the start, with no words of its own yet: what was passed on of your words has no row
  // of its own, so nothing has to move when the reply is written.
  expect(rail.map(place => place.row?.key ?? place.part)).toEqual(["later", "first", replyKey("ask"), "ask"]);
  expect(rail.map(place => place.part)).toEqual(["record", "record", "reply", "record"]);
  expect(rail.map(place => place.part === "record" ? place.passed : null)).toEqual([false, false, null, false]);
  expect(rail[2]).toMatchObject({ part: "reply", handed: [newer, older] });
  expect(rail[2]!.row!.report.description ?? null).toBeNull();
  // The work embeds in the report that ended the turn; how it was taken stands under the question that waits on you.
  expect(rail[0]).toMatchObject({ verdicts: true, work: false });
  expect(rail[1]).toMatchObject({ verdicts: false, work: true });
  // Your words hand up to the reply, and the reply to the report it passed a request on to.
  expect(rail.map(place => place.hands)).toEqual([false, false, true, true]);
});

test("a turn's rail: a dialogue is your words and, right above them, the Coordinator's reply, which holds what it passed on of them and hands up to the work", () => {
  const you = { party: "you" } as const, coordinator = { party: "coordinator", modelId: "m" } as const, owner = { party: "self", taskId: "T1", role: "owner" } as const;
  const said = (key: string, minute: number, kind: string, from: object, to: object | null, more: object = {}) =>
    ({ ...row(key, minute, kind, undefined, more), flow: { from, to }, name: { ends: [{ party: (from as { party: string }).party }, { party: (to as { party: string } | null)?.party }] } }) as unknown as HistoryRow;
  const ask = said("ask", 1, "dialogue", you, coordinator, { description: "I asked the owner.", answerFiles: { requestId: "m1", files: [] } });
  const older = said("older", 2, "request", coordinator, owner), newer = said("newer", 3, "request", coordinator, owner);
  const first = said("first", 5, "report", owner, you), later = said("later", 9, "question", owner, you, { currentWait: true });
  const turn: FeedTurn = { key: "t", at: 0, head: head("d"), above: [later, first], work: [], asks: [ask], passed: new Map([["ask", [older, newer]]]), told: [] };
  const rail = turnRail(turn, { from: owner, to: owner }, true);
  expect(rail.map(place => place.row?.key ?? place.part)).toEqual(["later", "first", replyKey("ask"), "ask"]);
  expect(rail.map(place => place.part)).toEqual(["record", "record", "reply", "record"]);
  // What was passed on has no row: the reply holds it, newest first, and opens it from its slips.
  expect(rail[2]).toMatchObject({ part: "reply", handed: [newer, older] });
  expect(rail[1]).toMatchObject({ part: "record", work: true });
  // Your words hand up to the reply, and the reply (as the request it passed on) to the owner's report.
  expect(rail.map(place => place.hands)).toEqual([false, false, true, true]);
  // Passed on to another Task later too, the reply still hands up through the request the owner above took up,
  // and on a resultless turn the standalone work row starts when that request was passed on.
  const child = said("child", 4, "request", coordinator, { party: "child", taskId: "T2", role: "owner" });
  const both = turnRail({ ...turn, passed: new Map([["ask", [older, child]]]) }, { from: owner, to: owner }, true);
  expect(both[2]).toMatchObject({ part: "reply", handed: [child, older], hands: true });
  const standingBoth = turnRail({ ...turn, above: [], passed: new Map([["ask", [older, child]]]) }, { from: owner, to: owner }, true);
  expect(standingBoth[0]).toMatchObject({ part: "work", at: older.report.at });
  // Each row is the record with only its own part: the reply is the Coordinator's to you, your words are yours alone.
  const { words, reply } = dialogueRows(ask)!;
  expect(reply).toMatchObject({ key: "reply:ask", report: { key: "ask", text: "", description: "I asked the owner." }, flow: { from: coordinator, to: you }, name: { ends: [{ party: "coordinator" }, { party: "you" }] } });
  expect(words).toMatchObject({ key: "ask", report: { text: "ask", description: null }, flow: { from: you, to: coordinator } });
  expect(words.report.answerFiles).toBeUndefined();
  // The same row read again is the same two rows; a dialogue is two rows even before the reply is written, so the row
  // does not change shape when it arrives.
  expect(dialogueRows(ask)!.reply).toBe(reply);
  const alone = dialogueRows(said("alone", 1, "dialogue", you, coordinator))!;
  expect(alone.reply).toMatchObject({ key: "reply:alone", report: { text: "" } });
  expect(alone.reply.report.description ?? null).toBeNull();
  expect(alone.words).toMatchObject({ key: "alone", report: { text: "alone" } });
});

test("a turn's rail: your answer stands where you gave it, says which question it answers, and ends that question only right over it", () => {
  const you = { party: "you" } as const, coordinator = { party: "coordinator", modelId: "m" } as const, owner = { party: "self", taskId: "T1", role: "owner" } as const;
  const said = (key: string, minute: number, kind: string, from: object, to: object | null, more: object = {}) =>
    ({ ...row(key, minute, kind, undefined, more), flow: { from, to }, name: { ends: [{ party: (from as { party: string }).party }, { party: (to as { party: string } | null)?.party }] } }) as unknown as HistoryRow;
  const ask = said("ask", 1, "request", you, owner), asked = { ...said("q", 3, "question", owner, you), outcome: { kind: "answered", who: "you", at: at(5) } } as HistoryRow;
  const words = said("w", 5, "dialogue", you, coordinator, { description: "I passed your answer on." });
  const passes = said("a", 6, "answer", coordinator, owner, { answers: "q" }), done = said("done", 9, "report", owner, you);
  const lower: FeedTurn = { key: "t", at: 0, head: head("a"), above: [asked], work: [], asks: [ask], passed: new Map(), told: [] };
  const upper: FeedTurn = { key: "w", at: 1, head: head("b"), above: [done], work: [], asks: [words], passed: new Map([["w", [passes]]]), told: [] };
  const self = { from: owner, to: owner };
  // The words stay in the turn they started, under the Coordinator's reply, which holds the answer it passed on of
  // them; the words name the question that answer closes.
  const rail = turnRail(upper, self, false);
  expect(rail.map(place => [place.row?.key, place.part === "record" ? place.answering : null])).toEqual([["done", []], [replyKey("w"), null], ["w", ["T1:q"]]]);
  expect(rail[1]).toMatchObject({ part: "reply", handed: [passes] });
  expect(rail.at(-1)).toMatchObject({ part: "record", answers: true, row: { report: { description: null } } });
  // In its own turn the question has nothing over it that answers it, so it says who answered it.
  expect(turnRail(lower, self, false).map(place => [place.row?.key, place.part === "record" && place.endAbove])).toEqual([["q", false], ["ask", false]]);
  // Right under its answer (the foot of the turn above, FeedDays) it does not say it again.
  expect(endsAbove(asked, rail.at(-1))).toBe(true);
  expect(endsAbove(asked, { row: done, answering: ["T1:other"] })).toBe(false);
  // Under that answer it hands up to it and is ended by it; under anything else it stands as it is.
  const lowerRail = turnRail(lower, self, false);
  expect(meetAbove(lowerRail, rail.at(-1))[0]).toMatchObject({ row: { key: "q" }, hands: true, endAbove: true });
  expect(meetAbove(lowerRail, rail.at(-1)).slice(1)).toEqual(lowerRail.slice(1));
  expect(meetAbove(lowerRail, rail[0])).toBe(lowerRail);
  expect(meetAbove(lowerRail, undefined)).toBe(lowerRail);
  // An answer given to the Task itself, right over its question: the question hands up to it and is ended there.
  const direct = said("direct", 4, "answer", you, owner, { answers: "q" });
  expect(turnRail({ ...lower, above: [direct, asked] }, self, false).map(place => [place.row?.key, place.hands, place.part === "record" && place.endAbove])).toEqual([["direct", false, false], ["q", true, true], ["ask", true, false]]);
  // A confirmation right above an answered question is not its answer: the question still says who answered it.
  expect(turnRail({ ...lower, above: [said("c", 4, "confirm", you, owner), asked] }, self, false)[1]).toMatchObject({ row: { key: "q" }, endAbove: false });
});

test("one message answering several questions ends each of them, whichever order its answers were passed on in", () => {
  const you = { party: "you" } as const, coordinator = { party: "coordinator", modelId: "m" } as const, owner = { party: "self", taskId: "T1", role: "owner" } as const;
  const said = (key: string, minute: number, kind: string, from: object, to: object | null, more: object = {}) =>
    ({ ...row(key, minute, kind, undefined, more), flow: { from, to } }) as unknown as HistoryRow;
  const self = { from: owner, to: owner };
  const question = (id: string, minute: number) => ({ ...said(id, minute, "question", owner, you), outcome: { kind: "answered", who: "you", at: at(9) } }) as HistoryRow;
  const asking: FeedTurn = { key: "t", at: 0, head: head("a"), above: [question("qb", 4), question("qa", 3)], work: [], asks: [said("ask", 1, "request", you, owner)], passed: new Map(), told: [] };
  const answering = (order: string[]): FeedTurn => ({ key: "w", at: 1, head: head("b"), above: [], work: [], asks: [said("w", 9, "dialogue", you, coordinator)],
    passed: new Map([["w", order.map((id, minute) => said(`a${id}`, 10 + minute, "answer", coordinator, owner, { answers: id }))]]), told: [] });
  const lower = turnRail(asking, self, false);
  for (const order of [["qa", "qb"], ["qb", "qa"]]) {
    const foot = turnRail(answering(order), self, false).at(-1)!;
    expect(foot).toMatchObject({ row: { key: "w" }, answering: expect.arrayContaining(["T1:qa", "T1:qb"]) });
    expect(meetAbove(lower, foot)[0]).toMatchObject({ row: { key: "qb" }, endAbove: true });
  }
});

test("an answer you gave the Task itself opens a turn of its own, and the question right under it is taken up by it", () => {
  const you = { party: "you" } as const, owner = { party: "self", taskId: "T1", role: "owner" } as const;
  const said = (key: string, minute: number, kind: string, from: object, to: object | null, more: object = {}) =>
    ({ ...row(key, minute, kind, undefined, more), flow: { from, to } }) as unknown as HistoryRow;
  const self = { from: owner, to: owner };
  const asked = { ...said("q", 3, "question", owner, you), outcome: { kind: "answered", who: "you", at: at(5) } } as HistoryRow;
  const asking: FeedTurn = { key: "t", at: 0, head: head("a"), above: [asked], work: [], asks: [said("ask", 1, "request", you, owner)], passed: new Map(), told: [] };
  const answering: FeedTurn = { key: "d", at: 5, head: head("b"), above: [said("done", 8, "report", owner, you)], work: [], asks: [said("direct", 5, "answer", you, owner, { answers: "q" })], passed: new Map(), told: [] };
  const foot = turnRail(answering, self, false).at(-1)!;
  expect(foot).toMatchObject({ row: { key: "direct" }, answering: ["T1:q"] });
  expect(meetAbove(turnRail(asking, self, false), foot)[0]).toMatchObject({ row: { key: "q" }, hands: true, endAbove: true });
});

test("a turn's rail: work going on now is the newest of its turn, at its top, whatever it has said already", () => {
  const you = { party: "you" } as const, owner = { party: "self", taskId: "T1", role: "owner" } as const;
  const said = (key: string, minute: number, kind: string, from: object, to: object | null, part: string) =>
    ({ ...row(key, minute, kind, { key: "t", part }), flow: { from, to } }) as unknown as HistoryRow;
  const ask = said("ask", 1, "request", you, owner, "ask"), asked = said("asked", 5, "question", owner, you, "result"), answer = said("answer", 6, "answer", you, owner, "after");
  const [turn] = feedTurns([answer, asked, ask], new Map([["t", { ...head("a"), live: true }]]));
  const rail = turnRail(turn!, { from: owner, to: owner }, true, true);
  // Your answer hands the work on again: it stands over it, not under the question it answered.
  expect(rail.map(place => [place.row?.key ?? place.part, place.hands])).toEqual([["work", false], ["answer", true], ["asked", true], ["ask", true]]);
  // How a result was taken waits for the work to end.
  expect(rail.some(place => place.part === "record" && place.verdicts)).toBe(false);
});

test("a turn whose report waits for your review takes no working card; one with an open question keeps it", () => {
  const turnWith = (kind: string, more: object) => feedTurns([row("end", 5, kind, { key: "t", part: "result" }, more)], new Map([["t", head("a")]]))[0]!;
  expect(cardTurn(turnWith("report", { set: "done", currentWait: true }))).toBeUndefined();
  expect(cardTurn(turnWith("question", { userQuestion: "open", currentWait: true }))).toBe("t");
});

test("a row's head names who it went to only where its kind does not say it", () => {
  const you = { party: "you" } as const, coordinator = { party: "coordinator" } as const, owner = { party: "self", taskId: "T1", role: "owner" } as const;
  const member = { ...owner, role: "member" } as const, child = { party: "child", taskId: "T2" } as const, parent = { party: "parent", taskId: "T0" } as const;
  const names = (from: object, to: object | null, report: object = {}) => namesRecipient({ flow: { from, to }, report } as never);
  // Your words to the Coordinator, its reply to you, its instruction to this Task's owner, the owner's report to you: never.
  expect([names(you, coordinator), names(coordinator, you), names(coordinator, owner), names(owner, you), names(owner, owner)]).toEqual([false, false, false, false, false]);
  // To another Task, to a member, a member's report to its owner, and the AI a stopped Run was carried on to: always.
  expect([names(coordinator, child), names(owner, parent), names(you, member), names(member, owner), names(owner, owner, { carriedOn: true })]).toEqual([true, true, true, true, true]);
  expect(names(owner, null)).toBe(false);
  // Where its line leads to no row, a report says who it went back to as well; a reply or a confirmation's kind says it.
  const unmet = (kind: string, to: object | null = you) => namesUnmetRecipient({ flow: { from: owner, to }, report: { kind } } as never);
  expect([unmet("report"), unmet("review"), unmet("dialogue"), unmet("confirm"), unmet("request"), unmet("report", null)]).toEqual([true, true, false, false, false, false]);
});
