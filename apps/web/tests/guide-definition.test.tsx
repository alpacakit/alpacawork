import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { I18nextProvider } from "react-i18next";
import type { Task } from "../src/data/types";
import { advanceGuide, partSelector, finishedHere, guideScreen, startsGuide, stillReads, tour, type GuideDefinition, type GuideFacts } from "../src/features/guide/guide-definition";
import { going, guideStage, moveGuide, pauseGuide, endGuide, putAway, resumeGuide, startGuide, type GoingStage } from "../src/features/guide/guide-state";
import { FIRST_GUIDE, GUIDES } from "../src/features/guide/guides";
import { useGuideRows, useNextSteps } from "../src/features/guide/learn";
import { coordinatorFacts } from "../src/features/guide/coordinator-turns";
import { awaiting, doneSince, foundDraft, handedOnSince, pushOff, standingSince, useMade } from "../src/features/guide/use-guide";
import { attachmentsValue } from "../src/domain/attachments";
import { draftDocument, emptyDocument, serialize, taskLabel, taskReferencesIn } from "../src/features/coordinator/editor/document";
import { askedWith, holdsTheirs, afterSend, edited, givenBack, guideAsked, observed, offered, replaced, restored } from "../src/features/coordinator/editor/lifecycle";
import { bringInAt, frontPart, placeBalloon, roomUnder, seenPart } from "../src/features/guide/Guide";
import { seenBoxOf, useBalloonPlacement } from "../src/features/guide/balloon-frame";
import { closeCourse, openCourse } from "../src/features/course/course-state";
import { SAMPLE_PROJECT_NAME } from "@alpacawork/contract";
import { TestWorkspace } from "./fixtures";

const started = { stage: "started", at: 1, seen: [] } as const;
const turn = { stage: "turn", at: 1, seen: [] } as const;
const facts = (over: Partial<GuideFacts>): GuideFacts =>
  ({ made: {}, on: () => false, stage: started, tasks: 0, doneHere: false, unknownReviews: false, soon: false, away: false, asked: null, theirs: false, aside: false, questions: 0, results: 0, working: 0, sent: false, busy: false, failed: false, settled: false, lost: false, drafting: false,
    open: null, reading: false, pushOff: false, ...over });
const guideOf = (id: string) => GUIDES.find(guide => guide.id === id)!;
const PHONE_GUIDE = guideOf("phone");
const step = (cursor: string, over: Partial<GuideFacts> = {}, guide: GuideDefinition = FIRST_GUIDE) =>
  advanceGuide(guide, facts({ stage: { ...started, cursor }, ...over }));
afterEach(() => { cleanup(); act(() => { for (const guide of GUIDES) guideStage(guide).set(null); }); });

test("the first request, once it has reached the coordinator, is said to be there, until it is read or something comes back", () => {
  expect(step("send").entry?.id).toBe("send");
  expect(step("send", { drafting: true }).entry?.id).toBe("send-ready");
  expect(step("send-ready", { sent: true, soon: true }).entry).toBeNull();
  expect(step("send-ready", { sent: true, busy: true }).entry?.id).toBe("received");
  expect(step("send-ready", { sent: true, tasks: 1, working: 1 }).entry?.id).toBe("received");
  expect(step("working", { sent: true, tasks: 1, working: 1 }).entry?.id).toBe("working");
  expect(step("send-ready", { sent: true, tasks: 1, questions: 1 }).entry?.id).toBe("question");
});

test("a reply that failed is not said to be work under way", () => {
  expect(step("send-ready", { sent: true, tasks: 1, working: 1, failed: true }).entry?.id).not.toBe("working");
});

test("one balloon stands while the AI works, whether or not the work is opened, and gives way to what comes back", () => {
  for (const over of [{}, { reading: true, open: "working" as const }]) {
    const waiting = step("working", { working: 1, ...over });
    expect([waiting.entry?.id, waiting.entry?.part]).toEqual(["working", "working"]);
  }
  expect(step("working", { questions: 1 }).entry?.id).toBe("question");
  expect(step("working", { questions: 1, reading: true, open: "question" }).entry?.id).toBe("answer");
  expect(step("working", { results: 1 }).entry?.id).toBe("result");
});

test("waiting instructions keep their position and point back to a completed action", () => {
  const answered = { ...turn, cursor: "result", seen: ["working", "question", "answer"] };
  for (const [change, reminder] of [
    [{ questions: 1 }, "question"], [{ working: 1 }, "working"], [{ questions: 1, reading: true, open: "question" }, "answer"],
  ] as const) {
    const waiting = advanceGuide(FIRST_GUIDE, facts({ stage: answered, ...change }));
    expect([waiting.entry?.id, waiting.again, waiting.next]).toEqual([reminder, true, answered]);
  }

  const draft = step("send", { drafting: true }).next;
  if (draft.stage === "done") throw Error("guide ended before sending");
  expect(advanceGuide(FIRST_GUIDE, facts({ stage: draft })).entry?.id).toBe("send");
});

test("an answer chosen is sent at the send button, over once it has gone", () => {
  const card = { open: "question", questions: 1, reading: true } as const;
  expect(step("answer", card).entry?.id).toBe("answer");
  expect(step("answer", { ...card, drafting: true }).entry?.id).toBe("send-answer");
  const sent = step("send-answer", { busy: true }).next;
  expect(sent).toMatchObject({ cursor: "result", seen: ["send-answer"] });
});

test("a report with no question leads to the report steps, and confirmed completion releases all task-only steps", () => {
  const report = { results: 1, tasks: 1, reading: true, open: "result" } as const;
  expect(step("working", report).entry?.id).toBe("accept");
  expect(step("accept", report).next.stage).not.toBe("done");
  const done = { ...report, doneHere: true, };
  expect(step("working", done).entry?.id).toBe("end");
  // Its last words wait for the person to end it there or go on.
  expect(step("end", done).next.stage).toBe("started");
  expect(advanceGuide(FIRST_GUIDE, facts({ ...done, stage: { ...started, cursor: "end", seen: ["end"] } })).next).toEqual({ stage: "done", read: true });
});

test("phone notifications wait through unloaded and closed cards until both card instructions are read", () => {
  const list = { pushOff: true } as const;
  const phone = (cursor: string, over: Partial<GuideFacts> = {}) => step(cursor, { ...list, ...over }, PHONE_GUIDE).entry?.id;
  // While the first work goes on, before anything comes back.
  expect(phone("phone-working", { working: 1 })).toBe("phone-working");
  expect(phone("phone-working", { working: 1, reading: true })).toBeUndefined();
  expect(phone("phone-working", { questions: 1, open: "question", drafting: true })).toBe("phone-swipe");
  expect(phone("phone-swipe")).toBeUndefined();
  // The question is read first: how to send is said once a choice is made.
  expect(phone("phone-swipe", { open: "question" })).toBeUndefined();
  expect(phone("phone-swipe", { open: "question", drafting: true })).toBe("phone-swipe");
  expect(phone("phone-swipe", { open: "result" })).toBe("phone-accept");
  expect(phone("phone-notify")).toBe("phone-notify");
  expect(phone("phone-notify", { reading: true })).toBeUndefined();
  // With notifications already on, it is over with the cards.
  expect(advanceGuide(PHONE_GUIDE, facts({ stage: { ...started, cursor: "phone-swipe", seen: ["phone-swipe", "phone-accept"] }, pushOff: false })).next)
    .toEqual({ stage: "done", read: true });
});

function Rows({ guides }: { guides: GuideDefinition[] }) {
  return useGuideRows(undefined, guides).map(row => <p key={row.key}>{row.name} <b>{row.what}</b> {row.done && <i data-how-to-done />}
    <button onClick={row.action.run}>{row.action.label}</button></p>);
}

/** A walkthrough of two rounds: one sets something, and one asks as before to see it hold. */
const FICTION = tour({
  id: "fiction", offer: { level: "rules", name: () => "A name", what: () => "What it does", minutes: 1,
    tips: [{ label: () => "One more thing", request: () => "Do that too" }] },
  beats: [
    { request: () => "Set it", ask: { say: () => "ask" }, wait: () => "wait", makes: ["automation"] },
    { ask: { say: () => "use it", part: "snippetMark" }, wait: () => "wait", makes: ["task"], open: { part: "madeTask", until: "openTask", say: () => "open" },
      looks: [{ id: "fiction-look", part: "checkList", next: true, say: () => "look" }] },
  ],
  place: { from: { part: "settings", say: () => "place" }, open: () => {}, part: "flow", say: () => "end" },
});
const FICTIONS = [FICTION];
/** The step said on these facts, stored as the balloon stores it: through a step that only begins a round. */
const fictionAt = (over: Partial<GuideFacts> = {}) => {
  for (;;) {
    const stage = guideStage(FICTION).get() as GoingStage;
    const progress = advanceGuide(FICTION, facts({ stage, ...over }));
    act(() => moveGuide(FICTION, stage, progress.next));
    if (progress.entry || progress.next.stage === "done" || progress.next === stage || JSON.stringify(progress.next) === JSON.stringify(stage)) return progress.entry?.id;
  }
};
const fictionPress = (id: string) => act(() => putAway(FICTION, id));

test("one definition is all a walkthrough takes: it is offered in the lists, goes through its rounds to its end, and is marked cleared", () => {
  if (!i18n.isInitialized) startI18n();
  render(<I18nextProvider i18n={i18n}><TestWorkspace><Rows guides={FICTIONS} /></TestWorkspace></I18nextProvider>);
  expect([screen.getByText(/A name/), screen.getByText("What it does")]).toHaveLength(2);
  const tryIt = (name: "try" | "again") => act(() => { fireEvent.click(screen.getByRole("button", { name: i18n.t(`chrome:howItWorks.${name}`) })); });
  const at = fictionAt, press = fictionPress;
  tryIt("try");
  expect(at()).toBe("fiction-ask");
  expect(at({ asked: "fiction" })).toBe("fiction-send");
  expect(at({ sent: true })).toBe("fiction-wait");
  // A question comes back: its row is pointed at, or its box once open; answered, the wait goes on. A second one too.
  const asking = { sent: true, made: { question: { key: "T9", id: "T9" } } };
  for (const answer of ["first", "second"]) {
    expect(at(asking), answer).toBe("fiction-asking");
    expect(at({ ...asking, on: part => part === "askingBox" }), answer).toBe("fiction-asked");
    expect(at({ sent: true }), answer).toBe("fiction-wait");
  }
  // So does work that stopped: its row is pointed at until the person has asked for it again, whatever was made of it.
  const failed = { key: "T9", id: "T9" };
  expect(at({ sent: true, made: { failed } })).toBe("fiction-failed");
  expect(at({ sent: true, busy: true, made: { failed } })).toBe("fiction-wait");
  // The second round begins as the first one's thing is there: what was sent for that is not taken for this one's.
  const set = { automation: { key: "A1", id: "A1" } };
  act(() => guideStage(FICTION).set({ ...guideStage(FICTION).get() as GoingStage, sent: true }));
  const waited = guideStage(FICTION).get() as GoingStage;
  const begun = advanceGuide(FICTION, facts({ stage: waited, sent: true, made: set }));
  expect(begun.entry).toBeNull();
  act(() => moveGuide(FICTION, waited, begun.next));
  expect(guideStage(FICTION).get()).toMatchObject({ cursor: "fiction-2-ask", intro: true });
  expect(guideStage(FICTION).get()).not.toHaveProperty("sent");
  expect(at({ made: set })).toBe("fiction-2-ask");
  // No request of its own: whatever the person put in is what this round sends.
  // Nothing is said of sending while it is still being chosen from a list.
  expect(at({ made: set, drafting: true, on: part => part === "choosing" })).toBe("fiction-2-ask");
  expect(at({ made: set, drafting: true })).toBe("fiction-2-send");
  expect(at({ made: set, sent: true })).toBe("fiction-2-wait");
  const made = { ...set, task: { key: "T9", id: "T9" } };
  expect(at({ sent: true, made })).toBe("fiction-2-open");
  expect(at({ sent: true, made, on: part => part === "openTask" || part === "checkList" })).toBe("fiction-look");
  press("fiction-look");
  // Where it is set is pointed out, and its last words are said there.
  expect(at({ sent: true, made, on: part => part === "settings" })).toBe("fiction-place");
  expect(at({ sent: true, made, on: part => part === "flow" })).toBe("fiction-end");
  // Its last words say it is cleared, and so do the lists, before they are put away.
  expect(guideStage(FICTION).get()).toMatchObject({ stage: "started", read: true });
  expect(document.querySelector("[data-how-to-done]")).not.toBeNull();
  expect(screen.getByRole("button", { name: i18n.t("chrome:howItWorks.again") })).toBeTruthy();
  act(() => endGuide(FICTION, FICTION.steps.at(-1)!, facts({ sent: true, made, stage: guideStage(FICTION).get() as GoingStage })));
  expect(guideStage(FICTION).get()).toEqual({ stage: "done", read: true });
  expect(document.querySelector("[data-how-to-done]")).not.toBeNull();
});

test("a request that came to nothing can be finished at its wait, in any round, and is not cleared by that", () => {
  const settled = { sent: true, settled: true };
  for (const [wait, made] of [["fiction-wait", {}], ["fiction-2-wait", { automation: { key: "A1", id: "A1" } }]] as const) {
    act(() => guideStage(FICTION).set({ stage: "started", at: 1, cursor: wait, seen: [] }));
    expect(fictionAt({ ...settled, made })).toBe(wait);
    expect((FICTION.steps.find(each => each.id === wait)!.next as (f: GuideFacts) => boolean)(facts({ ...settled, made }))).toBe(true);
    fictionPress(wait);
    fictionAt({ ...settled, made });
    expect(guideStage(FICTION).get(), wait).toEqual({ stage: "done" });
  }
});

function Offered() {
  return <>{useNextSteps() ? "next steps offered" : "not offered"}</>;
}

test("a feature tried over a half-done first guide puts that one aside: no first guide follows, and the next step is offered once one is cleared and none goes on", () => {
  render(<TestWorkspace><Offered /></TestWorkspace>);
  act(() => guideStage(FIRST_GUIDE).set({ ...started, cursor: "send" }));
  act(() => startGuide("policy"));
  expect(going(guideStage(FIRST_GUIDE).get())).toBeNull();
  // Nothing is offered after one put aside by hand; after one read to its end, what is left is.
  expect(screen.getByText("not offered")).toBeTruthy();
  act(() => pauseGuide(guideOf("policy")));
  expect(screen.getByText("not offered")).toBeTruthy();
  act(() => guideStage(guideOf("policy")).set({ stage: "done", read: true }));
  expect(screen.getByText("next steps offered")).toBeTruthy();
  // How to use, open beside it, lists the next one itself.
  act(() => openCourse());
  expect(screen.getByText("not offered")).toBeTruthy();
  act(() => closeCourse());
  expect(screen.getByText("next steps offered")).toBeTruthy();
  act(() => startGuide("checks"));
  expect(screen.getByText("not offered")).toBeTruthy();
});

test("only a phone's guide starts by itself: on a phone that never had it, kept apart from the computer's", () => {
  expect([guideScreen(false, true), guideScreen(true, true), guideScreen(true, false)]).toEqual(["computer", "phone", null]);
  expect(startsGuide(PHONE_GUIDE, null, "phone")).toBe(true);
  expect(startsGuide(PHONE_GUIDE, null, "computer")).toBe(false);
  expect(startsGuide(PHONE_GUIDE, { stage: "done" }, "phone")).toBe(false);
  // A walkthrough is the person's to start, the first one too.
  for (const guide of GUIDES) if (guide !== PHONE_GUIDE) expect([startsGuide(guide, null, "computer"), startsGuide(guide, null, "phone")]).toEqual([false, false]);
  expect(guideStage(PHONE_GUIDE)).not.toBe(guideStage(FIRST_GUIDE));
});

test("the coordinator is busy while anything sent is still with it, and a request is the guide's once sent after it began", () => {
  const at = "2026-01-01T00:00:00Z";
  expect(coordinatorFacts({ since: null, sending: [], turns: [{ id: "a", at, status: "running" }] })).toMatchObject({ sent: false, busy: true });
  expect(coordinatorFacts({ since: null, sending: ["b"], turns: [] }).busy).toBe(true);
  expect(coordinatorFacts({ since: Date.parse(at), sending: [], turns: [{ id: "a", at, status: "succeeded" }] })).toMatchObject({ sent: true, busy: false });
  expect(coordinatorFacts({ since: Date.parse(at), sending: ["b"], turns: [{ id: "a", at, status: "succeeded" }], ours: () => false }).sent).toBe(false);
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

test("replaying the guide starts at the input even in a workspace with existing tasks", () => {
  expect(advanceGuide(FIRST_GUIDE, facts({ stage: { ...started, intro: true }, tasks: 4, questions: 1 })).entry?.id).toBe("send");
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

test("a part on a surface still sliding in is brought into view once it has arrived, not while it moves", async () => {
  document.body.innerHTML = '<div id="sheet"><div style="overflow-y: auto"><div data-row></div></div></div>';
  const sheet = document.getElementById("sheet")!, row = document.querySelector<HTMLElement>("[data-row]")!;
  let arrive!: () => void, sliding = true;
  const finished = new Promise<void>(resolve => { arrive = () => { sliding = false; resolve(); }; });
  sheet.getAnimations = () => sliding ? [{ playState: "running", finished, effect: { getComputedTiming: () => ({ endTime: 300 }) } } as unknown as Animation] : [];
  row.parentElement!.getBoundingClientRect = () => ({ top: 0, bottom: 500, height: 500 }) as DOMRect;
  row.getBoundingClientRect = () => ({ top: 600, bottom: 640, height: 40, left: 0, width: 300 }) as DOMRect;
  const scroll = row.scrollIntoView = vi.fn();
  renderHook(() => useBalloonPlacement({ balloonRef: { current: null }, active: true, stepId: "look", selector: "[data-row]" }));
  expect(scroll).not.toHaveBeenCalled();
  await act(async () => { arrive(); await finished; });
  expect(scroll).toHaveBeenCalledOnce();
  cleanup();
  document.body.innerHTML = "";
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
  expect(stillReads(PHONE_GUIDE, { stage: "started", at: 1, seen: ["phone-swipe"] }, "push")).toBe(true);
  expect(stillReads(PHONE_GUIDE, { stage: "started", at: 1, seen: ["phone-notify"] }, "push")).toBe(false);
  expect([stillReads(PHONE_GUIDE, { stage: "done" }, "push"), stillReads(PHONE_GUIDE, null, "push"), stillReads(FIRST_GUIDE, started, "push")]).toEqual([false, false, false]);
});

test("notifications are off only when this browser made sure: it can have them, they are not blocked, and its subscription was read and there is none", () => {
  const read = (subscribed: boolean, permission: NotificationPermission = "default") => ({ permission, subscribed });
  expect([pushOff(true, read(false)), pushOff(true, read(false, "granted"))]).toEqual([true, true]);
  expect([pushOff(false, read(false)), pushOff(true, read(false, "denied")), pushOff(true, read(true, "granted")), pushOff(true, "reading"), pushOff(true, "failed")])
    .toEqual([false, false, false, false, false]);
});

test("a reload with work in progress waits for completion before resuming the walkthrough", () => {
  const stage = { ...turn, cursor: "removed-step", finished: ["T2"], seen: ["send", "send-ready"] };
  const loaded = facts({ stage, working: 1 });
  const waiting = advanceGuide(FIRST_GUIDE, { ...loaded, doneHere: undefined });
  expect(waiting.entry).toBeNull();
  expect(waiting.next).toEqual(stage);
  expect(advanceGuide(FIRST_GUIDE, { ...loaded, doneHere: true }).entry?.id).toBe("end");
});

test("what a walkthrough made and is finished meanwhile stays made: its steps pass over it, and it is cleared all the same", () => {
  const task = { key: "T9", id: "T9" };
  const stage = { ...started, cursor: "fiction-2-open", seen: [], made: { task } };
  // The Task is no longer among the Tasks: accepted, then gone from the list.
  const { made } = renderHook(() => useMade(["task"], stage, new Map()), { wrapper: TestWorkspace }).result.current;
  expect(made.task).toEqual({ ...task, gone: true });
  const over = facts({ stage, sent: true, made, on: part => part === "settings" });
  expect([advanceGuide(FICTION, over).entry?.id, FICTION.achieved!(over)]).toEqual(["fiction-place", true]);
});

test("the first guide asks again once the Task asked for is gone unfinished, at any step, and closes where it was finished", () => {
  for (const stage of [{ ...started, cursor: "unfold", seen: ["send", "send-ready"], sent: true }, { ...turn, cursor: "accept", seen: ["send", "send-ready"], sent: true }] as const) {
    const lost = facts({ stage, sent: true, lost: true });
    const { next } = advanceGuide(FIRST_GUIDE, lost);
    expect(next).toMatchObject({ stage: "started", seen: [], intro: true });
    expect(next).not.toHaveProperty("sent");
    expect(advanceGuide(FIRST_GUIDE, facts({ stage: next as GoingStage })).entry?.id).toBe("send");
    expect(advanceGuide(FIRST_GUIDE, { ...lost, doneHere: true }).entry?.id).toBe("end");
  }
  const left = (state: Task["state"]) => standingSince([{ state, createdAt: "2026-11-01T00:00:10Z" } as Task], Date.parse("2026-11-01T00:00:00Z")).length;
  expect([left("waiting"), left("error"), left("stopped"), left("held"), left("done")]).toEqual([1, 1, 0, 0, 0]);
  // A project made since is listed among the Tasks, and is no work that would come back.
  expect(standingSince([{ kind: "project", state: "todo", createdAt: "2026-11-01T00:00:10Z" } as Task], Date.parse("2026-11-01T00:00:00Z"))).toEqual([]);
});

test("a Task that asks or stopped elsewhere is not the guide's: only one in the practice project, or in the project in view, is", () => {
  const asks = { id: "T9", state: "error", ball: { holder: "user", reason: "question" }, parent: null, stateLog: [], projectId: "P2", createdAt: new Date().toISOString() } as unknown as Task;
  const at = (project: string | undefined, inView: string | null) => {
    const { made } = renderHook(() => useMade(["question", "failed"], { ...started, known: [] }, new Map([["T9", asks]]), project, inView), { wrapper: TestWorkspace }).result.current;
    return [made.question?.id, made.failed?.id];
  };
  expect([at("P1", "P1"), at(undefined, "P1")]).toEqual([[undefined, undefined], [undefined, undefined]]);
  expect([at("P2", "P2"), at(undefined, "P2"), at(undefined, null)]).toEqual(Array(3).fill(["T9", "T9"]));
});

test("the first guide follows the person into the Task they open at work, and after their answer says what comes of it", () => {
  const words = ((key: string) => key) as never;
  const at = (seen: string[], cursor: string, over: Partial<GuideFacts>) => {
    const now = facts({ stage: { ...started, cursor, seen, sent: true }, sent: true, tasks: 1, working: 1, ...over }), { entry, again } = advanceGuide(FIRST_GUIDE, now);
    return entry && [entry.id, again && entry.again ? entry.again(words, now) : entry.say(words, now), again ? undefined : entry.roles];
  };
  const asking = ["send", "send-ready"], received = [...asking, "received"], answered = [...received, "working", "question", "answer", "send-answer"];
  expect(at(asking, "received", { busy: true, working: 0 })).toEqual(["received", "tree:guide.say.received", "sent"]);
  expect(at(received, "working", {})).toEqual(["working", "tree:guide.say.working", "owner"]);
  expect(at(asking, "received", { open: "working", reading: true })).toEqual(["opened", "tree:guide.say.opened", undefined]);
  expect(at([...received, "working", "question"], "answer", { working: 0, questions: 1, open: "question", reading: true })).toEqual(["answer", "tree:guide.say.answer", undefined]);
  expect(at([...received, "working", "question"], "answer", { working: 0, questions: 1, open: "question", reading: true, drafting: true })).toEqual(["send-answer", "tree:guide.say.sendAnswer", undefined]);
  // An answer taken out of the input again is still the first one, until one was sent.
  const asked = { working: 0, questions: 1, open: "question", reading: true } as const;
  expect(at([...received, "working", "question", "answer"], "send-answer", asked)).toEqual(["answer", "tree:guide.say.answer", undefined]);
  expect(at(answered, "result", asked)).toEqual(["answer", "tree:guide.again.answer", undefined]);
  // A coordinator that failed hands nothing on.
  expect(at(asking, "received", { failed: true, working: 0 })).toBeNull();
  expect(at(answered, "result", { open: "working", reading: true })).toEqual(["opened", "tree:guide.say.openedAgain", undefined]);
  expect(at(answered, "result", {})).toEqual(["working", "tree:guide.again.working", undefined]);
  // The report comes into the open Task before the list has it: the list's words do not flash by.
  expect(at(answered, "result", { reading: true })).toBeNull();
});

test("a report is looked at, then finished: Done on the Task the guide made, and nothing is said of another one's", () => {
  const checks = guideOf("checks"), task = { key: "T9", id: "T9" }, check = { key: "K1", id: "K1" };
  const seen = ["checks-ask", "checks-send", "checks-wait", "checks-open"];
  const at = (cursor: string, over: Partial<GuideFacts>) => advanceGuide(checks, facts({ stage: { ...started, cursor, seen, sent: true }, sent: true, made: { task, check }, ...over })).entry?.id;
  const on: GuideFacts["on"] = part => part === "openTask" || part === "checkList" || part === "finishMade";
  expect(at("checks-list", { on })).toBe("checks-list");
  expect(at("checks-finish", { on })).toBe("checks-finish");
  expect(at("checks-list", { on: part => part === "settings", made: { check, task: { ...task, gone: true } } })).toBe("checks-place");
  // What it was for did not come with the Task: there is nothing to open, and it can be finished there.
  const place = checks.steps.find(step => step.id === "checks-place")!;
  const ends = (made: GuideFacts["made"]) => (place.next as (f: GuideFacts) => boolean)(facts({ sent: true, settled: true, made }));
  expect([ends({ task, check: null }), ends({ task, check })]).toEqual([true, false]);
  // Done is the made Task's own.
  expect(partSelector("finishMade", { task })).toContain('[data-reader-task="T9"]');
  // Work that stopped is said until it is open: what can be done there is on it.
  const failed = { ...task, id: "T8" };
  expect([at("checks-wait", { made: { failed } }), at("checks-wait", { made: { failed }, on: part => part === "openFailed" })]).toEqual(["checks-failed", undefined]);
});

test("a guide finished once stays finished: started again, put aside, or left for another one", () => {
  const policy = guideStage(guideOf("policy"));
  act(() => { policy.set({ stage: "done", read: true }); startGuide("policy"); });
  act(() => pauseGuide(guideOf("policy")));
  expect(policy.get()).toMatchObject({ paused: true, read: true });
  act(() => { startGuide("policy"); startGuide("checks"); });
  expect(policy.get()).toMatchObject({ paused: true, read: true });
});

test("a walkthrough left partway goes on from its step, in a round begun anew where that one's request had not gone out", () => {
  const policy = guideOf("policy"), stored = guideStage(policy);
  const at = { stage: "started", at: 1, seen: ["policy-ask"], cursor: "policy-wait", known: ["policy:1"] } as const;
  act(() => { stored.set({ ...at, sent: true }); startGuide("checks"); });
  expect(going(stored.get())).toBeNull();
  // Read back from the browser, as after a reload.
  act(() => { stored.set(JSON.parse(JSON.stringify(stored.get()))); startGuide("policy"); });
  expect(stored.get()).toEqual({ ...at, sent: true });
  expect(going(guideStage(guideOf("checks")).get())).toBeNull();
  // Its request not sent yet, one sent for another walkthrough meanwhile is not taken for its own: the round begins again now.
  act(() => { stored.set(at); startGuide("checks"); startGuide("policy"); });
  expect(stored.get()).toMatchObject({ seen: at.seen, cursor: at.cursor, intro: true });
  expect(stored.get()).not.toHaveProperty("known");
  expect((stored.get() as GoingStage & { at: number }).at).toBeGreaterThan(1);
  act(() => { stored.set({ ...at, sent: true }); startGuide("policy", GUIDES, true); });
  expect(stored.get()).toMatchObject({ seen: [], intro: true });
});

test("taking back a pause leaves one walkthrough going on, though another was begun meanwhile", () => {
  const policy = guideOf("policy"), before = { stage: "started", at: 1, seen: [], sent: true } as const;
  act(() => { guideStage(policy).set(before); pauseGuide(policy); startGuide("checks"); resumeGuide(policy, before); });
  expect(GUIDES.filter(guide => going(guideStage(guide).get())).map(guide => guide.id)).toEqual(["policy"]);
});

test("a request put in whole is not the person's own while it reads as put in, and their writing comes back over nothing of theirs", () => {
  const line = (text: string) => ({ type: "paragraph" as const, content: [{ type: "text" as const, text }] });
  const written = (...lines: ReturnType<typeof line>[]) => () => ({ type: "doc" as const, content: lines });
  const files = attachmentsValue([{ name: "a.png", path: "attachments/r0/a.png", absolutePath: "/a.png", size: 1 }]);
  const own = { doc: JSON.stringify(written(line("Agenda for tomorrow"))()), phase: "composing", requestId: "r0", ...files };
  const { values: put, aside } = replaced(own, line("Register a check"), "checks", null, null);
  expect(serialize(draftDocument(put))).toBe("Register a check");
  expect(put.attachments).toBeUndefined();
  const takenBack = restored(put, put);
  const addedTo = edited(put, written(line("Register a check, please")))!.values;
  const screens = replaced(own, line("Find checks"), "", null, null).values;
  const rows: readonly [string, Record<string, string>, boolean][] = [
    ["as put in", put, true],
    ["sent and taken back", takenBack, true],
    ["sent", afterSend(put, emptyDocument()), true],
    ["written on", addedTo, false],
    ["written on, then emptied", edited(addedTo, emptyDocument)!.values, true],
    ["with an example after it", offered(put, line("Try this"))!, false],
    ["with a file added", { ...takenBack, ...files }, false],
    ["a screen's request", screens, false],
    ["a screen's request taken back", restored(screens, screens), false],
  ];
  expect(rows.map(([name, input]) => [name, givenBack(input, aside!) !== null])).toEqual(rows.map(([name, , back]) => [name, back]));
  // With nothing set aside, only a guide's request as put in goes, its label too: the project in view puts its own there again.
  expect(rows.filter(([, input]) => givenBack(input, null)).map(([name]) => name)).toEqual(["as put in", "sent and taken back"]);
  const labelled = replaced({ doc: JSON.stringify(emptyDocument()), phase: "prepared" }, line("Register a check"), "checks", null, { id: "P100", title: SAMPLE_PROJECT_NAME }).values;
  const taken = givenBack(labelled, null)!;
  const held = (project: { id: string; title: string } | null) => [...taskReferencesIn(draftDocument(observed(taken, { panel: null, project }) ?? taken), [])];
  expect([serialize(draftDocument(taken)), held(null), held({ id: "P100", title: SAMPLE_PROJECT_NAME })]).toEqual(["", [], ["P100"]]);
  // What the person chose as a guide asked (a snippet) goes the same way, unless they wrote on it or beside it.
  const snippet = edited({ doc: JSON.stringify(emptyDocument()), phase: "prepared" }, written(line("Two"), line("designs")))!.values;
  const noted = askedWith(snippet, "Two\ndesigns", "snippet")!;
  expect([guideAsked(noted, draftDocument(noted)), holdsTheirs(noted), askedWith(noted, "Two\ndesigns", "snippet"), givenBack(noted, aside!)?.doc])
    .toEqual(["snippet", false, null, own.doc]);
  expect(holdsTheirs(edited(noted, written(line("Two designs, in blue")))!.values)).toBe(true);
  expect(askedWith(edited(snippet, written(line("My own"), line("Two"), line("designs")))!.values, "Two\ndesigns", "snippet")).toBeNull();
  const back = givenBack(takenBack, aside!)!;
  expect(back).toMatchObject({ doc: own.doc, phase: "composing", ...files });
  expect(back.asked).toBeUndefined();
  // It goes to the project in view, whatever the person's own was about, and stays when the screen is next read.
  const sample = { id: "P100", title: SAMPLE_PROJECT_NAME }, mine = { id: "P2", title: "Mine" };
  const about = { ...own, doc: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [taskLabel(mine), { type: "text", text: " Agenda" }] }] }), seenProject: "P2" };
  const seeded = observed({ doc: JSON.stringify(emptyDocument()), phase: "prepared" }, { panel: null, project: mine })!;
  // Nor does it matter what the input shows of the screen: the label taken off and the words sent, or a Task of theirs open in the panel.
  const unlabelled = afterSend({ ...about, seenProject: "P100" }, emptyDocument());
  const panel = observed({ doc: JSON.stringify(emptyDocument()), phase: "prepared", seenProject: "P100" }, { panel: { id: "T9", title: "Theirs" }, project: sample })!;
  expect([...taskReferencesIn(draftDocument(panel), [])]).toEqual(["T9"]);
  for (const before of [about, { ...about, seenProject: "P100" }, seeded, unlabelled]) {
    const addressed = replaced(before, line("Register a check"), "checks", null, sample).values;
    expect([...taskReferencesIn(draftDocument(addressed), [])]).toEqual(["P100"]);
    expect(observed(addressed, { panel: null, project: sample })).toBeNull();
  }
  expect([...taskReferencesIn(draftDocument(replaced(panel, line("Register a check"), "checks", null, sample).values), [])]).toEqual(["P100"]);
  // The next request takes an unchanged one's place; with a file added to it, the file alone is the person's.
  expect(replaced(takenBack, line("Register a policy"), "policy", aside, null).aside).toEqual(aside);
  expect(serialize(draftDocument(replaced({ ...takenBack, ...files }, line("Register a policy"), "policy", null, null).aside!))).toBe("");
  // Whose request the input holds, written on too.
  expect([put, takenBack, addedTo, edited(put, emptyDocument)!.values, screens].map(input => guideAsked(input, draftDocument(input))))
    .toEqual(["checks", "checks", "checks", null, null]);
});

test("where a feature is set is said beside what it points at: that closed or left, the step that opens it comes round", () => {
  const analysis = guideOf("analysis"), reply = { key: "R1", id: "R1" };
  const at = (cursor: string, seen: string[], ...on: string[]) =>
    advanceGuide(analysis, facts({ stage: { ...started, cursor, seen, sent: true }, sent: true, settled: true, made: { reply }, on: part => on.includes(part) })).entry?.id;
  const read = ["analysis-ask", "analysis-send", "analysis-wait", "analysis-open"];
  expect(at("analysis-place", read, "panel")).toBe("analysis-place");
  // The conversation closed there; the analysis left, in the same load or gone on with after a pause.
  expect(at("analysis-place", read)).toBe("analysis-open");
  const there = [...read, "analysis-place"];
  expect([at("analysis-end", there, "figures"), at("analysis-end", there), at("analysis-end", there, "panel")]).toEqual(["analysis-end", "analysis-open", "analysis-place"]);
});

test("a feature's guide goes by its own request, passes over a Task put on hold, and waits again for one worked on anew", () => {
  if (!i18n.isInitialized) startI18n();
  const checks = guideOf("checks");
  const at = (cursor: string, seen: string[], over: Partial<GuideFacts>, guide = checks) =>
    advanceGuide(guide, facts({ stage: { ...started, cursor, seen }, ...over })).entry?.id;
  // The person's own words, or another guide's request, are not this one's.
  expect([at("checks-ask", [], { drafting: true }), at("checks-ask", [], { asked: "policy" }),
    at("checks-ask", [], { asked: "checks" })]).toEqual(["checks-ask", "checks-ask", "checks-send"]);

  const seen = ["checks-ask", "checks-send", "checks-wait", "checks-open"];
  const task = { key: "T9", id: "T9" };
  const open: GuideFacts["on"] = part => part === "openTask" || part === "checkList";
  expect(at("checks-list", seen, { sent: true, on: open, made: { task } })).toBe("checks-list");
  expect(at("checks-list", seen, { sent: true, on: open, made: { task: { ...task, pending: true } } })).toBe("checks-wait");

  // A report counts once its row is the person's to review: not while the Run that wrote it is still going.
  const madeBy = (state: string, ball: object | null) => renderHook(() => useMade(["task"], { ...started, known: [] },
    new Map([["T9", { id: "T9", state, ball, projectId: "P1", stateLog: [], createdAt: new Date().toISOString() } as unknown as Task]])), { wrapper: TestWorkspace }).result.current.made.task;
  expect([madeBy("waiting", { holder: "owner" }), madeBy("waiting", { holder: "user", reason: "question" })]).toEqual([null, null]);
  expect([madeBy("waiting", { holder: "user", reason: "review" }), madeBy("done", null)]).toEqual([{ key: "T9", id: "T9", project: "P1" }, { key: "T9", id: "T9", project: "P1", gone: true }]);

  const held = { id: "T9", state: "held", projectId: "P1", stateLog: [], createdAt: new Date().toISOString() } as unknown as Task;
  const stage = { ...started, seen, made: { task } };
  expect(renderHook(() => useMade(["task"], stage, new Map([["T9", held]])), { wrapper: TestWorkspace }).result.current.made.task?.gone).toBe(true);

  // Read to its end, it is cleared only where the check it was for was registered.
  const registered = { key: "K1", id: "K1" };
  expect([checks.achieved!(facts({ made: { task, check: null } })), checks.achieved!(facts({ made: { task, check: registered } }))]).toEqual([false, true]);
});

test("work handed on counts until the person's turn begins there, a report just in included", () => {
  const user = (reason: string) => ({ holder: "user", reason }) as unknown as Task["ball"];
  const on = (state: Task["state"], ball: Task["ball"] = null, createdAt = "2026-11-01T00:00:10Z") =>
    handedOnSince([{ state, ball, createdAt } as Task], Date.parse("2026-11-01T00:00:00Z"));
  expect([on("todo"), on("doing"), on("waiting"), on("error", user("failed"))]).toEqual([true, true, true, true]);
  expect([on("waiting", user("review")), on("done"), on("held"), on("doing", null, "2026-10-31T00:00:00Z")]).toEqual([false, false, false, false]);
});

test("a Task finished while its walkthrough was put aside counts as made, and one an agent split it into does not", () => {
  const stage = { ...started, cursor: "fiction-2-wait", seen: [], known: [] };
  const at = (over: object) => {
    const task = { id: "T9", state: "done", ball: null, parent: null, projectId: "P1", stateLog: [], createdAt: new Date().toISOString(), ...over } as unknown as Task;
    return renderHook(() => useMade(["task"], stage, new Map([["T9", task]])), { wrapper: TestWorkspace }).result.current.made.task;
  };
  const made = { automation: { key: "A1", id: "A1" }, task: at({}) };
  expect(advanceGuide(FICTION, facts({ stage, sent: true, settled: true, made, on: part => part === "settings" })).entry?.id).toBe("fiction-place");
  expect(at({ parent: "T8" })).toBeNull();
});

test("a walkthrough of the practice project goes on only there: elsewhere it says the way back, and nothing there counts as made", () => {
  const checks = guideOf("checks");
  const at = (cursor: string, over: Partial<GuideFacts>) => {
    const seen = ["checks-ask", "checks-send", "checks-wait"].slice(0, ["checks-ask", "checks-send", "checks-wait", "checks-open"].indexOf(cursor));
    return advanceGuide(checks, facts({ stage: { ...started, cursor, seen }, away: true, ...over })).entry?.id;
  };
  expect([at("checks-ask", {}), at("checks-send", { asked: "checks" }), at("checks-wait", { sent: true }), at("checks-open", { sent: true, made: { task: { key: "T9", id: "T9" } } })])
    .toEqual(["checks-away", "checks-away", "checks-wait", "checks-away"]);
  // The first one too: a person with projects of their own may begin it from any of them.
  const first = (over: Partial<GuideFacts>) => advanceGuide(FIRST_GUIDE, facts({ stage: started, away: true, ...over })).entry?.id;
  expect([first({}), first({ asked: FIRST_GUIDE.id }), first({ away: false })]).toEqual(["computer-away", "computer-away", "send"]);
  // Not sent yet, it asks again once they are back: what they wrote elsewhere is not its request. Sent, it goes on.
  const ready = { ...started, cursor: "send-ready", seen: ["send"] };
  const left = advanceGuide(FIRST_GUIDE, facts({ stage: ready, away: true, drafting: true })).next as GoingStage;
  expect(left).toMatchObject({ cursor: "send", seen: [], intro: true });
  expect(advanceGuide(FIRST_GUIDE, facts({ stage: left })).entry?.id).toBe("send");
  expect(advanceGuide(FIRST_GUIDE, facts({ stage: { ...ready, sent: true }, away: true, sent: true, working: 1 })).next).not.toHaveProperty("intro");
  act(() => { guideStage(FIRST_GUIDE).set({ ...ready, paused: true }); startGuide(FIRST_GUIDE.id); });
  expect(guideStage(FIRST_GUIDE).get()).toMatchObject({ cursor: "send", seen: [], intro: true });
  // One that asks where the person is has nowhere to go back to.
  expect(advanceGuide(guideOf("analysis"), facts({ stage: { ...started, cursor: "analysis-ask", seen: [] }, away: true })).entry?.id).toBe("analysis-ask");
  const task = { id: "T9", state: "waiting", ball: { holder: "user", reason: "review" }, parent: null, stateLog: [], projectId: "P1", createdAt: new Date().toISOString() } as unknown as Task;
  const madeIn = (project: string) => renderHook(() => useMade(["task"], { ...started, known: [] }, new Map([["T9", task]]), project), { wrapper: TestWorkspace }).result.current.made.task;
  expect([madeIn("P1")?.id, madeIn("P2")]).toEqual(["T9", null]);
});

test("a step whose row is under a tab the list does not show points at that tab, and at the row once it is seen", () => {
  const made = { task: { key: "T9", id: "T9" }, automation: { key: "A1", id: "A1" } };
  const said = (guide: GuideDefinition, cursor: string, on: readonly string[], over: Partial<GuideFacts> = {}) => {
    const { entry } = advanceGuide(guide, facts({ stage: { ...started, cursor }, sent: true, on: part => on.includes(part), ...over }));
    return entry && [entry.id, entry.part];
  };
  const policy = guideOf("policy"), automation = guideOf("automation");
  expect(said(policy, "policy-open", ["toReview"], { made })).toEqual(["policy-open-tab", "toReview"]);
  expect(said(policy, "policy-open", ["toReview", "madeTask"], { made })).toEqual(["policy-open", "madeTask"]);
  // On the right tab already, or with no list on the screen, there is no tab to point at.
  expect(said(policy, "policy-open", [], { made })).toEqual(["policy-open", "madeTask"]);
  expect(said(FIRST_GUIDE, "question", ["toReview"], { questions: 1 })).toEqual(["question-tab", "toReview"]);
  expect(said(FIRST_GUIDE, "result", ["toReview"], { results: 1 })).toEqual(["result-tab", "toReview"]);
  expect(said(automation, "automation-open", ["toAutomations", "toReview"], { made })).toEqual(["automation-open-tab", "toAutomations"]);
  // Another project's list is left first.
  expect(said(policy, "policy-open", ["toReview"], { made, away: true })?.[0]).toBe("policy-away");
});
