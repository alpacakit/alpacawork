import { expect, test } from "vitest";
import { render } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { I18nextProvider } from "react-i18next";
import type { Task } from "../src/data/types";
import { advanceGuide, finishedHere, firstGuideRead, guideScreen, startsGuide, stillReads, type GuideFacts } from "../src/features/guide/guide-definition";
import { awaiting, coordinatorFacts, doneSince, foundDraft, pushOff } from "../src/features/guide/use-guide";
import { bringInAt, frontPart, placeBalloon, roomUnder, seenPart } from "../src/features/guide/Guide";
import { seenBoxOf } from "../src/features/guide/balloon-frame";
import { PhoneSwipePicture } from "../src/features/guide/PhoneSwipePicture";
import { automationsHome } from "../src/features/automations/place";
import { useViewStore } from "../src/state/view-store";

const started = { stage: "started", at: 1, seen: [] } as const;
const turn = { stage: "turn", seen: [] } as const;
const facts = (over: Partial<GuideFacts>): GuideFacts =>
  ({ guide: "computer", made: null, opened: false, enabled: false, checkOpen: false, stage: started, tasks: 0, doneHere: false, unknownReviews: false, soon: false, talked: false, questions: 0, results: 0, working: 0, labelled: false, sent: false, busy: false, settled: false, drafting: false,
    open: null, reading: false, pushOff: false, apps: false, check: undefined, checksListed: false, ...over });
const step = (cursor: string, over: Partial<GuideFacts> = {}) =>
  advanceGuide(facts({ stage: { ...started, cursor }, ...over }));

test("a fast coordinator still introduces itself before the task, even after a reload", () => {
  expect(step("send").entry?.id).toBe("send");
  expect(step("send", { drafting: true }).entry?.id).toBe("send-ready");
  expect(step("send-ready", { sent: true, soon: true }).entry).toBeNull();
  const f = { sent: true, talked: true, tasks: 1, questions: 1 };
  const received = step("send-ready", f);
  expect(received.entry?.id).toBe("received");
  expect(advanceGuide(facts({ ...f, stage: { ...started, cursor: "received", seen: ["received"] } })).entry?.id).toBe("working");
});

test("opening the task releases the row instruction, even if its row has already moved to Review", () => {
  const rows = { tasks: 1, questions: 1 };
  const before = step("open-row", rows);
  expect(before.entry?.id).toBe("open-row");
  expect(before.next.stage).toBe("started");
  if (before.next.stage === "done") throw Error("guide ended before opening the row");
  const reload = advanceGuide(facts({ ...rows, stage: JSON.parse(JSON.stringify(before.next)) }));
  expect(reload.entry?.id).toBe("open-row");
  expect(advanceGuide(facts({ ...rows, stage: before.next, reading: true, open: "question" })).entry?.id).toBe("detail");
});

test("waiting instructions keep their position and point back to a completed action", () => {
  // Both opening a row early and following its instruction give the person a way back.
  const opened = step("open-row", { working: 1, reading: true }).next;
  if (opened.stage === "done") throw Error("guide ended before the detail explanation");
  const closed = advanceGuide(facts({ stage: opened, questions: 1 }));
  expect([closed.entry?.id, closed.again, closed.next]).toEqual(["open-row", true, opened]);
  expect(advanceGuide(facts({ stage: opened, questions: 1, reading: true })).entry?.id).toBe("detail");

  const working = { ...turn, cursor: "question", seen: ["received", "working"] };
  const answered = advanceGuide(facts({ stage: working, questions: 1, open: "question" }), "answer").next;
  if (answered.stage === "done") throw Error("guide ended while answering");
  for (const [change, reminder] of [
    [{ questions: 1 }, "question"], [{ busy: true }, "received"], [{ working: 1 }, "working"],
  ] as const) {
    const waiting = advanceGuide(facts({ stage: answered, ...change }));
    expect([waiting.entry?.id, waiting.again, waiting.next]).toEqual([reminder, true, answered]);
  }

  const draft = step("send", { drafting: true }).next;
  if (draft.stage === "done") throw Error("guide ended before sending");
  expect(advanceGuide(facts({ stage: draft })).entry?.id).toBe("send");
});

test("a draft entered while reading the detail cannot preempt the answer explanation", () => {
  const choice = { open: "question", questions: 1, drafting: true, reading: true } as const;
  expect(step("detail", choice).entry?.id).toBe("detail");
  const before = step("answer", choice);
  expect([before.entry?.id, before.acknowledge]).toEqual(["answer", true]);
  const acknowledged = { ...started, cursor: "answer", seen: ["answer"] };
  expect(advanceGuide(facts({ ...choice, stage: acknowledged })).entry?.id).toBe("send-answer");
  const waitingForTarget = step("answer", { ...choice, drafting: false }).next;
  if (waitingForTarget.stage === "done") throw Error("guide ended before the answer controls loaded");
  expect(advanceGuide(facts({ ...choice, stage: waitingForTarget })).entry?.id).toBe("answer");
  const shown = advanceGuide(facts({ ...choice, drafting: false, stage: { ...started, cursor: "answer" } }), "answer").next;
  if (shown.stage === "done") throw Error("guide ended while answering");
  expect(advanceGuide(facts({ ...choice, stage: shown })).entry?.id).toBe("send-answer");
});

test("a report with no question leads to the report steps, and confirmed completion releases all task-only steps", () => {
  const report = { results: 1, tasks: 1, reading: true, open: "result" } as const;
  expect(step("stop", report).entry?.id).toBe("more");
  expect(step("label", { ...report, drafting: true, labelled: true }).entry?.id).toBe("label");
  expect(step("label", report).entry?.id).toBe("accept");
  expect(step("more", report).next.stage).not.toBe("done");
  const done = { ...report, doneHere: true, talked: true, apps: true };
  expect(step("detail", done).entry?.id).toBe("phone");
  // The phone's words come last; read, or where Settings hold none, the guide is over.
  expect(step("phone", { ...done, apps: false }).next).toEqual({ stage: "done", read: true });
  expect(advanceGuide(facts({ ...done, stage: { ...started, cursor: "phone", seen: ["phone"] } })).next).toEqual({ stage: "done", read: true });
});

test("phone notifications wait through unloaded and closed cards until both card instructions are read", () => {
  const list = { guide: "phone", pushOff: true } as const;
  expect(step("phone-grip", list).entry).toBeNull();
  expect(step("phone-grip", { ...list, open: "result" }).entry?.id).toBe("phone-grip");
  expect(step("phone-swipe", list).entry).toBeNull();
  expect(step("phone-swipe", { ...list, open: "question" }).entry?.id).toBe("phone-swipe");
  expect(step("phone-notify", list).entry?.id).toBe("phone-notify");
  expect(step("phone-notify", { ...list, reading: true }).entry).toBeNull();
});

test("a tour follows what its request made, stays where it is meanwhile, and is over once read to its end", () => {
  const tour = (cursor: string, over: Partial<GuideFacts> = {}) => step(cursor, { guide: "automation", ...over });
  expect(tour("automation-intro").entry?.id).toBe("automation-intro");
  expect(tour("automation-ask").entry?.id).toBe("automation-ask");
  expect(tour("automation-ask", { drafting: true }).entry?.id).toBe("automation-send");
  expect(tour("automation-send", { sent: true }).entry?.id).toBe("automation-wait");
  expect(tour("automation-wait", { sent: true, made: "A2" }).entry?.id).toBe("automation-open");
  expect(tour("automation-open", { sent: true, made: "A2", opened: true }).entry?.id).toBe("automation-about");
  // Back on the page's own screen, what has changed is said before it is over.
  const end = advanceGuide(facts({ guide: "automation", stage: { ...started, cursor: "automation-on", seen: ["automation-about", "automation-on"] }, made: "A2" })).entry;
  expect(end?.id).toBe("automation-end");
  // The switch turned on puts the last look away with no press, so the end's own button goes back.
  useViewStore.getState().showAutomations(automationsHome);
  end?.leave?.();
  expect(useViewStore.getState().automations).toBeNull();
  const read = { ...started, cursor: "automation-end", seen: ["automation-about", "automation-on", "automation-end"] };
  expect(advanceGuide(facts({ guide: "automation", stage: read, made: "A2", opened: true })).next).toEqual({ stage: "done", read: true });
});

test("the features are offered once a first guide is read to its end, not after one closed by hand", () => {
  // A phone's is over at its last step: its swipe, with notifications already on.
  const swiped = advanceGuide(facts({ guide: "phone", stage: { ...started, cursor: "phone-grip", seen: ["phone-grip", "phone-swipe"] }, pushOff: false })).next;
  expect(swiped).toEqual({ stage: "done", read: true });
  expect([firstGuideRead({ stage: "done", read: true }, null), firstGuideRead(null, swiped)]).toEqual([true, true]);
  expect([firstGuideRead({ stage: "done" }, { stage: "done" }), firstGuideRead(null, null), firstGuideRead(started, null)]).toEqual([false, false, false]);
});

test("a tour whose reply changed nothing offers to finish instead of waiting on, and finishing ends it", () => {
  const sent = { guide: "policy", sent: true, stage: { ...started, cursor: "policy-wait", seen: ["policy-intro", "policy-ask", "policy-send"] } } as const;
  const waiting = advanceGuide(facts(sent)).entry!;
  expect([waiting.id, (waiting.next as (f: GuideFacts) => boolean)(facts(sent))]).toEqual(["policy-wait", false]);
  const nothing = facts({ ...sent, settled: true });
  expect((advanceGuide(nothing).entry!.next as (f: GuideFacts) => boolean)(nothing)).toBe(true);
  const finished = facts({ ...sent, settled: true, stage: { ...sent.stage, seen: [...sent.stage.seen, "policy-wait"] } });
  expect(advanceGuide(finished).next).toEqual({ stage: "done", read: true });
});

test("a tour says what it changes before its request goes in, holding what the input already held as not written", () => {
  const begun = { ...started, intro: true } as const;
  const on = (stage: Extract<GuideFacts["stage"], { stage: "started" }>, over: Partial<GuideFacts> = {}) => {
    const { entry, next } = advanceGuide(facts({ guide: "checks", stage, ...over }));
    return { id: entry?.id, next: next as typeof stage & { intro?: true } };
  };
  expect([on(begun).id, on(begun).next.intro]).toEqual(["checks-intro", true]);
  const asked = on({ ...begun, cursor: "checks-intro", seen: ["checks-intro"] });
  expect([asked.id, asked.next.intro]).toEqual(["checks-ask", true]);
  const sending = on(asked.next, { drafting: true });
  expect([sending.id, sending.next.intro]).toEqual(["checks-send", undefined]);
});

test("the checks tour shows the check registered for next time, and passes it over where none was", () => {
  const seen = ["checks-intro", "checks-ask", "checks-send", "checks-wait", "checks-open", "checks-list", "checks-evidence"];
  const after = (over: Partial<GuideFacts>) => advanceGuide(facts({ guide: "checks", made: "T3",
    stage: { ...started, cursor: "checks-evidence", seen }, ...over })).entry?.id;
  const check = { id: "K1", project: "P1" };
  expect(after({ check })).toBe("checks-register");
  expect(after({ check, checksListed: true })).toBe("checks-registered");
  expect(after({ check: null })).toBe("checks-end");
});

test("the swipe's picture says what the swipe does on the open card: Send on a question, Done on a report", () => {
  if (!i18n.isInitialized) startI18n();
  const said = (open: "question" | "result") => {
    const { entry } = step("phone-swipe", { guide: "phone", open });
    const { container, unmount } = render(<I18nextProvider i18n={i18n}><PhoneSwipePicture answer={entry!.picture!(facts({ open }))} /></I18nextProvider>);
    const words = container.textContent;
    unmount();
    return words;
  };
  expect([said("question"), said("result")]).toEqual([i18n.t("reader:swipe.send"), i18n.t("reader:nextQuestion.done")]);
});

test("the guide starts by itself only for a new person: never stored, on the welcome, with no Task in the whole workspace", () => {
  const at = (welcome: boolean, tasks: number) => ({ screen: "computer", welcome, tasks }) as const;
  expect(startsGuide("computer", null, at(true, 0))).toBe(true);
  expect(startsGuide("computer", null, at(true, 3))).toBe(false);
  expect(startsGuide("computer", null, at(false, 0))).toBe(false);
  expect(startsGuide("computer", { stage: "done" }, at(true, 0))).toBe(false);
});

test("a phone has a guide of its own: started on a phone's first look whatever the work, and kept apart from the computer's", () => {
  expect([guideScreen(false, true), guideScreen(true, true), guideScreen(true, false)]).toEqual(["computer", "phone", null]);
  expect(startsGuide("phone", null, { screen: "phone", welcome: false, tasks: 12 })).toBe(true);
  expect(startsGuide("phone", null, { screen: "computer", welcome: true, tasks: 0 })).toBe(false);
  expect(startsGuide("phone", { stage: "done" }, { screen: "phone", welcome: false, tasks: 12 })).toBe(false);
});

test("the coordinator is busy while anything sent is still with it, and a request is the guide's once sent after it began", () => {
  const at = "2026-01-01T00:00:00Z";
  expect(coordinatorFacts({ since: null, sending: [], turns: [{ id: "a", at, status: "running" }] })).toMatchObject({ sent: false, busy: true });
  expect(coordinatorFacts({ since: null, sending: ["b"], turns: [] }).busy).toBe(true);
  expect(coordinatorFacts({ since: Date.parse(at), sending: [], turns: [{ id: "a", at, status: "succeeded" }] })).toMatchObject({ sent: true, busy: false });
});

test("a balloon stands right by its part, clear of the boxes it is told to, on the side where that is nearest", () => {
  const view = { width: 1360, height: 900 };
  const send = { left: 940, top: 846, width: 32, height: 32 }, foot = { left: 380, top: 655, width: 600, height: 235 };
  const button = { left: 380, top: 607, width: 120, height: 36 };
  const size = { width: 200, height: 48 };
  // Beside the foot, at the send button's own height: nearer than over the foot.
  const beside = placeBalloon(send, size, view, "right", "middle", [foot, button]);
  expect(beside).toMatchObject({ side: "right", x: send.left + send.width + 12 });
  expect(beside.x).toBeGreaterThanOrEqual(foot.left + foot.width);
  expect(beside.y + beside.arrow).toBe(send.top + send.height / 2);
  // No room beside it (the foot as wide as the view): over the foot, not over the button standing clear of its left end.
  const wide = { ...foot, left: 8, width: 1344 }, far = { ...send, left: 1300 };
  const over = placeBalloon(far, size, view, "right", "middle", [wide, button]);
  expect(over).toMatchObject({ side: "top", y: wide.top - 12 - size.height });
  expect(over.x + over.arrow).toBe(far.left + far.width / 2);
  // A box in its way there is stood clear of as well.
  const panel = { left: 8, top: 200, width: 1344, height: 443 };
  expect(placeBalloon(far, size, view, "right", "middle", [wide, panel]).y).toBe(panel.top - 12 - size.height);
  const asked = { left: 887, top: 424, width: 432, height: 404 }, detail = { left: 832, top: 12, width: 516, height: 876 };
  const left = placeBalloon(asked, { width: 496, height: 68 }, view, "left", "start", [detail]);
  expect(left.x + 496).toBeLessThanOrEqual(detail.left);
  expect(left.y).toBe(asked.top);
  // A detail taking the whole screen leaves no room round it: the balloon stands by the question, not over it.
  const whole = placeBalloon(asked, { width: 496, height: 68 }, view, "left", "start", [{ left: 0, top: 0, ...view }]);
  expect(whole.x + 496).toBeLessThanOrEqual(asked.left);
  // A conversation taking all the room over the input: never over the input it was told to keep clear; with no room
  // anywhere round it but over the input, over its own head.
  const conversation = { left: 8, top: 12, width: 1344, height: 636 }, across = { ...foot, left: 0, width: view.width };
  const head = placeBalloon(conversation, size, view, "top", "middle", [across]);
  expect(head).toMatchObject({ side: "top", y: 8 });
  const aside = placeBalloon({ ...conversation, left: 380, width: 600 }, size, view, "top", "middle", [foot]);
  const overlap = aside.x < foot.left + foot.width && aside.x + size.width > foot.left && aside.y + size.height > foot.top;
  expect(overlap).toBe(false);
  // The send button at the view's end, a maximized conversation over it and the words beside it: no side stands clear,
  // and the balloon would hide the button, so it stands by the button, never over it.
  const narrow = { width: 900, height: 640 }, sendAtEnd = { left: 843, top: 587, width: 32, height: 32 }, small = { width: 194, height: 48 };
  const by = placeBalloon(sendAtEnd, small, narrow, "right", "middle", [{ left: 0, top: 12, width: 900, height: 560 }, { left: 0, top: 540, width: 830, height: 70 }]);
  expect(by.x + small.width <= sendAtEnd.left || by.x >= sendAtEnd.left + sendAtEnd.width).toBe(true);
});

test("a wide balloon at the input of an open Task reaches over the detail, never over the row with Done", () => {
  const { entry } = advanceGuide(facts({ stage: { ...turn, cursor: "label", seen: ["more"] }, open: "result", reading: true, drafting: true, labelled: true, results: 1, tasks: 1 }));
  expect(entry?.id).toBe("label");
  // The parts at 1440px: the chip in the input, the row over it, and the detail beside the list.
  const boxes: Record<string, { left: number; top: number; width: number; height: number }> = {
    foot: { left: 22, top: 778, width: 354, height: 102 }, overInput: { left: 22, top: 738, width: 354, height: 32 },
    detail: { left: 394, top: 12, width: 982, height: 876 },
  };
  const size = { width: 468, height: 76 };
  const at = placeBalloon({ left: 42, top: 792, width: 158, height: 20 }, size, { width: 1440, height: 900 }, entry!.side ?? "top", entry!.align,
    (entry!.clear ?? []).flatMap(name => boxes[name] ?? []));
  expect(at.y + size.height).toBeLessThanOrEqual(boxes.overInput!.top);
});

test("replaying the guide starts at the input even in a workspace with existing tasks", () => {
  expect(advanceGuide(facts({ stage: { ...started, intro: true }, tasks: 4, questions: 1 })).entry?.id).toBe("send");
});

test("shown again, what the input already held is not writing; a change to it is", () => {
  const intro = { stage: "started", at: 5, seen: [], intro: true } as const;
  const found = foundDraft(intro, "old words", null);
  expect(found?.same).toBe(true);
  expect(foundDraft(intro, "old words", found)?.same).toBe(true);
  expect(foundDraft(intro, "old words and more", found)?.same).toBe(false);
  expect(foundDraft(started, "old words", found)).toBeNull();
});

test("a box under the balloon gets room at its end from the balloon's top down, and none when the balloon is off it", () => {
  const sheet = { top: 300, bottom: 844 };
  expect(roomUnder(sheet, { top: 600, bottom: 700 })).toBe(244);
  expect(roomUnder(sheet, { top: 250, bottom: 320 })).toBe(594);
  expect(roomUnder(sheet, { top: 100, bottom: 200 })).toBe(0);
});

test("a row partly under a detail widened over the list is ringed only where it is seen", () => {
  const row = { left: 24, top: 185, width: 533, height: 33 };
  const middle = { x: 290, y: 201 };
  // The detail lies over the list from 428 rightwards: the ring, drawn 4px outside its part, stops short of it.
  expect(frontPart(row, middle, x => x < 428)).toEqual({ left: 24, top: 185, width: 400, height: 33 });
  // Covered from the left (to 100), the same from that side.
  expect(frontPart(row, middle, x => x >= 100)).toEqual({ left: 104, top: 185, width: 453, height: 33 });
  // Nothing over it, or only the next row's edge touching its last pixel: the whole row.
  expect(frontPart(row, middle, () => true)).toEqual(row);
  expect(frontPart(row, middle, (_, y) => y < 217.4)).toEqual(row);
});

test("a part filling a card from side to side is ringed inside its borders, not along them", () => {
  const boxes = { card: { left: 100, top: 100, width: 300, height: 200 }, list: { left: 101, top: 150, width: 298, height: 60 } };
  document.body.innerHTML = '<div id="card" style="border: 1px solid"><div id="list" style="box-shadow: 0 0 1px black"></div></div>';
  for (const [id, box] of Object.entries(boxes)) document.getElementById(id)!.getBoundingClientRect = () =>
    ({ ...box, right: box.left + box.width, bottom: box.top + box.height }) as DOMRect;
  const ringed = seenBoxOf(document.getElementById("list")!);
  // The ring is drawn 4px outside this box: a pixel clear of the card's borders at 101 and 399.
  expect([ringed.left, ringed.left + ringed.width]).toEqual([106, 394]);
  document.body.innerHTML = "";
});

test("a part reaching under the input at a detail's foot is pointed at where it is seen, above the input", () => {
  // A phone's sheet from 282 to 844, keeping 162px at its foot for the input and its row: the question's box runs past that.
  const question = { left: 37, top: 362, width: 341, height: 448 };
  expect(seenPart(question, { top: 282, bottom: 682 })).toEqual({ left: 37, top: 362, width: 341, height: 320 });
  // Seen whole, it is pointed at whole.
  expect(seenPart({ ...question, height: 200 }, { top: 282, bottom: 682 })).toEqual({ ...question, height: 200 });
});

test("a part taller than what its pane shows above the input is brought in from its head, though the whole pane could hold it", () => {
  // A phone's sheet 562px tall, 400px of it seen above the input and its row: a 448px question is brought to its head.
  const seen = { top: 282, bottom: 682 };
  expect(bringInAt(448, seen)).toBe("start");
  expect(bringInAt(300, seen)).toBe("nearest");
});

test("a row whose turn the person has already answered from here is not theirs, while it still stands in the list", () => {
  const rows = [{ taskId: "T1", section: "review" }, { taskId: "T2", section: "review" }];
  const task = (id: string) => ({ id, ball: { holder: "user", reason: "result" } }) as unknown as Task;
  const byId = new Map([["T1", task("T1")], ["T2", task("T2")]]);
  expect(awaiting(rows, byId, () => false, "T1")).toEqual({ questions: 0, results: 2, open: "result" });
  expect(awaiting(rows, byId, each => each.id === "T1", "T1")).toEqual({ questions: 0, results: 1, open: null });
});

test("Done pressed before the guide began (again) is not its own; Done pressed since is, on the same Task too", () => {
  const again = { stage: "started", at: 9, seen: [], intro: true } as const;
  const old = { press: "R1", task: "T1" };
  const first = doneSince(again, [old], null);
  expect(first.fresh).toEqual([]);
  expect(doneSince(again, [old], first).fresh).toEqual([]);
  const later = doneSince(turn, [old], first);
  expect(later.fresh).toEqual([]);
  // Pressed while any step shows (words waiting to be sent, say): it is the guide's.
  expect(doneSince(turn, [old, { press: "R5", task: "T5" }], later).fresh).toEqual(["T5"]);
  // The Task finished before the guide began, opened again and Done pressed on it again: a new press, the guide's.
  expect(doneSince(turn, [{ press: "R7", task: "T1" }], later).fresh).toEqual(["T1"]);
});

test("the close holds while the server says a Task pressed Done on here is finished, and nothing else opens it", () => {
  expect(finishedHere(["done", undefined])).toBe(true);
  expect(finishedHere([undefined, "done"])).toBe(true);
  expect(finishedHere(["review", undefined])).toBeUndefined();
  expect(finishedHere(["review", "held", "stopped", null])).toBe(false);
  expect(finishedHere([])).toBe(false);
  // Taken back and put on hold: nothing goes on, nothing is said, and the guide is not over; awaiting again, Done is
  // what holds on it (pressing Done again goes on to the close).
  expect(step("accept", { doneHere: false }).next.stage).not.toBe("done");
});

test("just before reading, what is stored now says whether a step left still reads it: none once put away or ended", () => {
  expect(stillReads("phone", { stage: "started", at: 1, seen: ["phone-grip"] }, "push")).toBe(true);
  expect(stillReads("phone", { stage: "started", at: 1, seen: ["phone-notify"] }, "push")).toBe(false);
  expect([stillReads("phone", { stage: "done" }, "push"), stillReads("phone", null, "push"), stillReads("computer", started, "push")]).toEqual([false, false, false]);
});

test("notifications are off only when this browser made sure: it can have them, they are not blocked, and its subscription was read and there is none", () => {
  const read = (subscribed: boolean, permission: NotificationPermission = "default") => ({ permission, subscribed });
  expect([pushOff(true, read(false)), pushOff(true, read(false, "granted"))]).toEqual([true, true]);
  expect([pushOff(false, read(false)), pushOff(true, read(false, "denied")), pushOff(true, read(true, "granted")), pushOff(true, "reading"), pushOff(true, "failed")])
    .toEqual([false, false, false, false, false]);
});

test("a reload with work in progress waits for completion before resuming the walkthrough", () => {
  const stage = { ...turn, cursor: "removed-step", finished: ["T2"], seen: ["send", "send-ready", "received"] };
  const loaded = facts({ stage, working: 1, apps: true });
  const waiting = advanceGuide({ ...loaded, doneHere: undefined });
  expect(waiting.entry).toBeNull();
  expect(waiting.next).toEqual(stage);
  expect(advanceGuide({ ...loaded, doneHere: true }).entry?.id).toBe("phone");
});
