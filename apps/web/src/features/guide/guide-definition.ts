import type { TFunction } from "i18next";
import { userTurn } from "@alpacawork/contract";
import type { Task } from "@/data/types";
import { exampleInDraft } from "@/features/coordinator/editor/draft";
import { openSettings } from "@/state/dialog-store";
import { openAutomation } from "@/features/automations/open";
import type { GuideStage } from "./guide-state";

/** The walkthroughs share one ordered step table and one progression rule (advanceGuide). */
export const PARTS = {
  /** The box at the foot where requests are written: folded to one line, or open. */
  input: "[data-coordinator-capsule], [data-composer-frame]",
  /** The foot that box stands in, open or folded (the row of buttons over it stands outside it). */
  foot: "[data-coordinator-card]",
  /** The words written in that box (the field itself, over the buttons at its foot). */
  words: ":is([data-coordinator-capsule], [data-composer-frame]) [role=textbox]",
  /** Its send button, while there is something to send. */
  send: "[data-ask-send]:not(:disabled)",
  /**
   * Where the coordinator is seen at work: "Open conversation" over that box, which says what it is doing (pressed, it
   * opens the conversation), or the open conversation as a whole.
   */
  coordinator: "[data-coordinator-pill]:has(> [data-coordinator-expand]), [data-coordinator-panel]",
  /** What stands in the row over that box: the conversation's button, and the buttons of the Task open in the detail. */
  overInput: "[data-coordinator-fold-row] > *",
  /** The open conversation's own panel, over the foot. */
  panel: "[data-coordinator-panel]",
  /** A task can move into Review before its first explanation has been read. */
  workingRow: '[data-row-section="doing"], [data-row-section="todo"], [data-row-section="awaited"], [data-row-section="review"]',
  /** A list row awaiting the person's answer to a question. */
  questionRow: '[data-row-turn="question"]',
  /** A list row awaiting the person for anything else: a report, mostly. */
  resultRow: '[data-row-turn="result"]',
  /** The detail beside the list, where an open Task is read. */
  detail: ":is([data-inbox-center-pane]:not([data-empty]), [data-reader-mode=sheet])",
  /** The open questions in the detail, in their box: each one's number, what it asks and its choices. */
  asked: "[data-waiting-report-actions]",
  /** The detail while it lies over the page (over the list, or taking the whole screen), not beside the list. */
  /** Done, which accepts a report, once it can be pressed. */
  finish: "[data-task-done]:not(:disabled)",
  /** Change state in the detail, where a Task (and the AI on it) is stopped. */
  taskState: "[data-task-state]:not(:disabled)",
  /** A label in that box, at its left end: the project or Task a message goes to. */
  label: ":is([data-coordinator-capsule], [data-composer-frame]) [data-label=task]",
  /** The project's name (a phone's menu button), whose menu holds the settings. */
  settings: '[data-guide-part="settings"]',
  /** That button while no Task is open in the detail: the list is what is seen under it. */
  settingsOverList: 'body:not(:has(:is([data-inbox-center-pane]:not([data-empty]), [data-reader-mode=sheet]))) [data-guide-part="settings"]',
  /** The open Task's own buttons in the row over the input (auto-swipe, Change state, Done), while the conversation is folded. */
  taskButtons: "[data-coordinator-fold-row] [data-task-action-slot]",
  /** A phone's Task sheet's grip: the short bar at its top. */
  grip: '[data-guide-part="grip"]',
  /** The row of what a tour's request made (`{made}` is its ID): an automation, or a Task. */
  madeAutomation: '[data-automation-row="{made}"]',
  madeTask: '[data-row="{made}"]',
  /** What an open automation does, as read from its code, and what turns it on: its switch, or before the first time a button. */
  about: "[data-automation-about]",
  turnOn: '[data-automation-toggle], [data-automation-band="before-on"] [data-automation-band-act]',
  /** The open Task's checks, and what the AI wrote with its OK or NG on the open one. */
  checkList: "[data-turn-check-list]",
  evidence: "[data-verdict-note]",
} as const;
export type GuidePart = keyof typeof PARTS;
/** What a row awaiting the person awaits (its `data-row-turn`): an answer to a question, or anything else (a report). */
export const turnKind = (task: Pick<Task, "ball">): "question" | "result" => userTurn(task.ball)?.reason === "question" ? "question" : "result";
export type GuideSide = "top" | "bottom" | "left" | "right";
/** Where along the part the balloon lines up: its middle, or its start or end (clear of what stands at the other end). */
export type GuideAlign = "start" | "middle" | "end";

/**
 * What the guide reads to choose its step: all of it already on the screen (use-guide.ts gathers it). The rows come from
 * the list in view. A step whose part is not on the screen waits for its target.
 */
export type GuideFacts = {
  /** The guide going on: the screen's own, or a tour. */
  guide: GuideId;
  /** This browser's stage of that guide; never "done" here (a guide that is over shows nothing). */
  stage: Exclude<GuideStage, { stage: "done" }>;
  /** The Tasks in the workspace. */
  tasks: number;
  /** Visible list's rows awaiting the person: asking a question, or bringing a result. */
  questions: number; results: number;
  /** Rows still being worked on or about to be, in the list (In progress, Not started, Waiting). */
  working: number;
  /** The input holds a label (a project's or a Task's). */
  labelled: boolean;
  /** The server says a Task the person pressed Done on since the guide began is finished, or undefined while that confirmation is pending. */
  doneHere: boolean | undefined;
  /** Listed review rows whose projection has not arrived yet. */
  unknownReviews: boolean;
  /** The conversation with the coordinator holds messages (it has not been cleared). */
  talked: boolean;
  /** A request went to the coordinator after the guide started. */
  sent: boolean;
  /** The coordinator is still on what the person sent (about to send, handing over, or working on it). */
  busy: boolean;
  /** What the person sent can still be taken back ("about to send"): the coordinator does not have it yet. */
  soon: boolean;
  /** The input holds something to send (written since the first step was shown again, while it is). */
  drafting: boolean;
  /** A Task is seen in the detail, whatever its state. */
  reading: boolean;
  /** The Task seen in the detail: the person's turn on it (a question, or anything else), or being worked on. */
  open: "question" | "result" | "working" | null;
  /**
   * Notifications are off on this browser, as it has itself made sure (pushOff): false whenever that is not made sure
   * (anything else, or not read yet), and when no step left reads it.
   */
  pushOff: boolean;
  /** Settings hold the guide to the phone here (not on a touch screen). */
  apps: boolean;
  /** This PC has Claude Code or Codex, whose past conversations can be looked through; undefined until detected. */
  conversations: boolean | undefined;
  /** What the tour's request made, once it is there: the new automation, or the Task with its checks looked at. */
  made: string | null;
  /** That automation or Task is open, the automation is on, and one of the Task's checks is open. */
  opened: boolean; enabled: boolean; checkOpen: boolean;
};

/**
 * A role a step's picture of who does what can light (`roles`): the coordinator (the conversation and the input), or a
 * Task's owner; or, as "sent", the way what the person sends goes: to the coordinator, and from it on to a Task's owner.
 */
export type GuideRole = "coordinator" | "owner" | "sent";

/** The part of a walkthrough that a step belongs to. The table itself sets presentation order. */
export type GuidePhase = "task" | "close" | "phone" | GuideTour;

/** Where settings show the computer's guide again: named as it is closed, and as it is over once read to its end. */
export const shownAgainAt = (t: TFunction) => ({ settings: t("chrome:appBar.settings"), tab: t("panels:settings.tabs.general"), guide: t("panels:settings.personal.guide") });

/** The kinds of screen with a guide of their own: a computer's (a wide screen), and a phone's (a narrow one, touched). */
export type GuideScreen = "computer" | "phone";
/** The walkthroughs of one feature, shown only when the person starts them, on any screen. */
export const TOURS = ["automation", "checks"] as const;
export type GuideTour = typeof TOURS[number];
export type GuideId = GuideScreen | GuideTour;
export const isTour = (guide: GuideId): guide is GuideTour => (TOURS as readonly string[]).includes(guide);
/**
 * Which guide a screen shows: a computer's on a wide screen, a phone's on a narrow one touched; none on a narrow one with
 * a pointer (a window made small on a computer).
 */
export const guideScreen = (narrow: boolean, coarse: boolean): GuideScreen | null => !narrow ? "computer" : coarse ? "phone" : null;
/** What a guide starts by: the screen it is seen on, whether the welcome is on the screen, and the Tasks in the whole workspace. */
export type GuideOpening = { screen: GuideScreen | null; welcome: boolean; tasks: number };
/**
 * Each guide: the phases it includes; when it starts by itself on a browser that has never had it (a tour never does;
 * a computer's guide begun on a phone goes on on a computer, and the welcome says so); and what is said as it is closed
 * by hand. A guide with a `close` phase, and a tour, are over by being read.
 */
export const GUIDES: Record<GuideId, { phases: readonly GuidePhase[]; starts: (at: GuideOpening) => boolean; closed: (t: TFunction) => string }> = {
  // A new person's first look: on the welcome, with no Task in the whole workspace (not someone with work elsewhere
  // opening an empty project). Shown again from How to use.
  computer: { phases: ["task", "close"], starts: at => at.welcome && at.tasks === 0, closed: t => t("tree:guide.closed", shownAgainAt(t)) },
  // The first look on a phone, whatever was done on a computer.
  phone: { phases: ["phone"], starts: at => at.screen === "phone", closed: t => t("tree:guide.closedPhone") },
  automation: { phases: ["automation"], starts: () => false, closed: t => t("tree:guide.closedTour") },
  checks: { phases: ["checks"], starts: () => false, closed: t => t("tree:guide.closedTour") },
};

/** What a step reads from outside the screen for itself alone: this browser's own notifications, this PC's agents. */
export type GuideRead = "push" | "agents";

export type GuideEntry = {
  id: string;
  phase: GuidePhase;
  /** The head can be shown now. Otherwise it stays pending. */
  when: (facts: GuideFacts) => boolean;
  part?: GuidePart;
  clear?: readonly GuidePart[];
  side?: GuideSide;
  align?: GuideAlign;
  turn?: boolean;
  /** The person performed this action, even if they did it before its explanation. */
  completed?: (facts: GuideFacts) => boolean;
  /** This branch no longer applies. Skipping it never unlocks a reminder. */
  past?: (facts: GuideFacts) => boolean;
  /** When this completed instruction can help the person return to the pending one. */
  repeatWhen?: (facts: GuideFacts) => boolean;
  /** A goal reached while this step is active. If already reached on arrival, offer Got it. */
  goal?: (facts: GuideFacts) => boolean;
  next?: boolean;
  /** What the button that puts the step away says, where "Next" would not fit. */
  nextLabel?: (t: TFunction) => string;
  /** A step's second button, left out where `shown` says it cannot work. */
  action?: { label: (t: TFunction) => string; run: (t: TFunction, facts: GuideFacts) => void; shown?: (facts: GuideFacts) => boolean };
  say: (t: TFunction, facts: GuideFacts) => string;
  again?: (t: TFunction) => string;
  reads?: readonly GuideRead[];
  roles?: GuideRole;
  picture?: (facts: GuideFacts) => GuidePicture;
};

/**
 * A picture a step can show under its words (`picture`): answering on a phone by a swipe, which sends a question's
 * answer or finishes a report's Task.
 */
export type GuidePicture = "send" | "done";

const turnSection = (t: TFunction) => t("tree:home.turn");
/**
 * The person's turn open in the detail, as a question or a report, while nothing they sent is still with the
 * coordinator: what they just sent (an answer in their own words, one more) answers it, so it is not said to be awaiting
 * them until what comes of it is known.
 */
const openTurn = (f: GuideFacts, kind: "question" | "result") => f.open === kind && !f.busy;
const finish = (t: TFunction) => t("ui:coordinatorCard.done");
/**
 * Every step at the input stands clear of the foot, what stands in the row over it, the conversation's panel while it is
 * open, and the detail: what is read and pressed there stays seen.
 */
const AT_INPUT = { clear: ["foot", "overInput", "panel", "detail"], side: "top" } as const;
/**
 * A step at the input while a report is open stands right over the input, from its start: its arrow lands on the input
 * (or the label in it) with nothing between, and Done at the end of the row over the input stays seen.
 */
const OVER_INPUT = { clear: ["foot", "detail"], side: "top", align: "start" } as const;
/** Whether a screen's guide has a close: only there are the Tasks Done is pressed on kept and read (finishedHere). */
export const hasClose = (guide: GuideId) => GUIDES[guide].phases.includes("close");
/** What a swipe of the open card does, in the screen's own words: Done, and the hold swipe's. */
const swipeWords = (t: TFunction) => ({ finish: finish(t), hold: t("reader:swipe.hold") });

const existingWork = (f: GuideFacts) => f.tasks > 0 && !f.stage.cursor && !(f.stage.stage === "started" && f.stage.intro);
const hasRow = (f: GuideFacts) => f.working + f.questions + f.results > 0;
const reportInstead = (f: GuideFacts) => !f.unknownReviews && f.questions === 0 && f.results > 0;

/** A tour's first two steps: its request put in the input (nothing is read or made until it is sent), then sending it. */
const ask = (tour: GuideTour, words: (t: TFunction) => string): readonly GuideEntry[] => [
  { id: `${tour}-ask`, phase: tour, part: "input", ...AT_INPUT, align: "end",
    completed: f => f.drafting || f.sent, repeatWhen: f => !f.drafting && !f.sent, when: f => !f.drafting && !f.sent,
    action: { label: t => t("tree:guide.fillRequest"), run: t => exampleInDraft(words(t)) },
    say: t => t("tree:guide.tour.ask") },
  { id: `${tour}-send`, phase: tour, part: "send", clear: ["words", "overInput", "panel"], side: "right",
    completed: f => f.sent, repeatWhen: f => f.drafting && !f.sent, when: f => f.drafting,
    say: t => t("tree:guide.tour.send") },
];
/**
 * The last words of a screen's guide: where the other features are, with the one that pays off at once (checks from past
 * conversations), offered only where this PC has such conversations.
 */
const features = (id: string, phase: GuidePhase, part: GuidePart, when: (f: GuideFacts) => boolean): GuideEntry => ({
  id, phase, part, side: "bottom", align: "end", next: true, reads: ["agents"],
  when: f => when(f) && f.conversations !== undefined,
  nextLabel: t => t("tree:guide.dismiss"),
  action: { label: t => t("tree:guide.fillRequest"), run: t => exampleInDraft(conversationRequest(t)), shown: f => !!f.conversations },
  say: (t, f) => t(f.conversations ? "tree:guide.say.features" : "tree:guide.say.featuresOnly"),
});
/** The requests the tours and the features' empty screens put in the input. */
export const automationRequest = (t: TFunction) => t("tree:guide.automationRequest");
export const checksRequest = (t: TFunction) => t("tree:guide.checksRequest");
export const conversationRequest = (t: TFunction) => t("tree:guide.conversationRequest");

/** First-time presentation order. Only a completed action or an inapplicable branch can release a waiting step. */
export const GUIDE: readonly GuideEntry[] = [
  { id: "send", phase: "task", part: "input", ...AT_INPUT, align: "end",
    completed: f => f.drafting || f.sent, past: existingWork,
    repeatWhen: f => f.stage.stage === "started" && !f.drafting && !f.sent, when: f => !f.drafting && !f.sent,
    action: { label: t => t("tree:guide.tryExample"), run: t => exampleInDraft(t("tree:guide.example")) },
    say: t => t("tree:guide.say.send") },
  { id: "send-ready", phase: "task", part: "send", clear: ["words", "overInput", "panel"], side: "right", completed: f => f.sent, past: f => existingWork(f) && !f.drafting, repeatWhen: f => f.drafting, when: f => f.drafting,
    say: t => t("tree:guide.say.sendReady"), again: t => t("tree:guide.say.sendReady") },
  { id: "received", phase: "task", part: "coordinator", clear: ["foot", "overInput"], side: "top", next: true, past: f => hasRow(f) && !f.sent && !f.talked && !f.busy, repeatWhen: f => f.busy && !f.soon, when: f => (f.sent || f.busy || f.talked) && !f.soon, roles: "sent",
    say: t => t("tree:guide.say.received"), again: t => t("tree:guide.again.received") },
  { id: "working", phase: "task", part: "workingRow", side: "bottom", next: true, repeatWhen: f => f.working > 0 && !f.busy && !f.questions && !f.results, when: hasRow, roles: "owner",
    say: t => t("tree:guide.say.working", { section: turnSection(t) }), again: t => t("tree:guide.again.working", { section: turnSection(t) }) },
  { id: "open-row", phase: "task", part: "workingRow", side: "bottom", completed: f => f.reading, repeatWhen: f => f.stage.stage === "started" && hasRow(f) && !f.reading && !f.busy, when: hasRow,
    say: t => t("tree:guide.say.openRow") },
  { id: "detail", phase: "task", part: "detail", clear: ["foot", "overInput"], side: "left", next: true, when: f => f.reading,
    say: t => t("tree:guide.say.detail") },
  { id: "stop", phase: "task", part: "taskState", side: "top", align: "end", next: true,
    past: f => f.stage.stage === "turn" || f.questions > 0 || f.results > 0, when: f => f.open === "working",
    say: t => t("tree:guide.say.stop", { stop: t("ui:state.stopped") }) },
  { id: "question", phase: "task", turn: true, part: "questionRow", side: "bottom", repeatWhen: f => f.questions > 0 && f.open !== "question", completed: f => f.open === "question", past: reportInstead, when: f => f.questions > 0,
    say: t => t("tree:guide.say.question"), again: t => t("tree:guide.again.question") },
  { id: "answer", phase: "task", turn: true, part: "asked", clear: ["detail", "foot", "overInput"], side: "left", align: "start", repeatWhen: f => openTurn(f, "question") && !f.drafting, past: reportInstead, goal: f => f.drafting, when: f => openTurn(f, "question"),
    say: t => t("tree:guide.say.answer"), again: t => t("tree:guide.again.answer") },
  { id: "send-answer", phase: "task", turn: true, part: "send", clear: ["input", "detail"], side: "top", align: "end",
    repeatWhen: f => openTurn(f, "question") && f.drafting, past: reportInstead, completed: f => f.busy && !f.drafting && f.open !== "question", when: f => openTurn(f, "question") && f.drafting, roles: "sent",
    say: t => t("tree:guide.say.sendAnswer"), again: t => t("tree:guide.again.sendAnswer") },
  { id: "result", phase: "task", turn: true, part: "resultRow", side: "bottom", repeatWhen: f => f.results > 0 && f.open !== "result", completed: f => f.open === "result", when: f => f.results > 0,
    say: t => t("tree:guide.say.result"), again: t => t("tree:guide.again.result") },
  { id: "more", phase: "task", turn: true, part: "input", ...OVER_INPUT,
    goal: f => f.drafting, when: f => openTurn(f, "result"),
    action: { label: t => t("tree:guide.tryExample"), run: t => exampleInDraft(t("tree:guide.moreExample")) },
    say: t => t("tree:guide.say.more") },
  { id: "label", phase: "task", turn: true, part: "label", ...OVER_INPUT,
    past: f => f.open === "result" && !f.labelled || f.busy && !f.drafting, when: f => f.open === "result" && f.drafting && f.labelled,
    say: t => t("tree:guide.say.label") },
  { id: "accept", phase: "task", turn: true, part: "finish", side: "top", align: "end", repeatWhen: f => openTurn(f, "result") && !f.drafting, when: f => openTurn(f, "result") && !f.drafting,
    say: t => t("tree:guide.say.accept", { finish: finish(t) }), again: t => t("tree:guide.again.accept", { finish: finish(t) }) },
  { id: "phone", phase: "close", part: "settings", side: "bottom", align: "end", next: true, picture: () => "send",
    action: { label: t => t("tree:guide.openSteps"), run: () => openSettings("apps") },
    past: f => !f.apps, when: f => f.apps,
    say: t => t("tree:guide.say.phone", { settings: t("chrome:appBar.settings"), apps: t("panels:settings.tabs.apps") }) },
  features("features", "close", "settings", () => true),
  { id: "phone-grip", phase: "phone", part: "grip", side: "top", next: true,
    when: f => f.open === "question" || f.open === "result",
    say: t => t("tree:guide.say.phoneGrip") },
  { id: "phone-swipe", phase: "phone", part: "taskButtons", clear: ["foot", "coordinator", "asked"], side: "top", align: "end", next: true,
    picture: f => f.open === "question" ? "send" : "done", when: f => f.open === "question" || f.open === "result",
    say: (t, f) => t(f.open === "question" ? "tree:guide.say.phoneQuestion" : "tree:guide.say.phoneResult", swipeWords(t)) },
  // Before the notifications: that step waits for them to be off, and would hold these words back.
  features("phone-features", "phone", "settingsOverList", f => !f.reading),
  { id: "phone-notify", phase: "phone", part: "settingsOverList", side: "bottom", align: "end", next: true, reads: ["push"],
    when: f => f.pushOff && !f.reading,
    action: { label: t => t("tree:guide.openNotifications"), run: () => openSettings("notifications") },
    say: t => t("tree:guide.say.phoneNotify") },
  ...ask("automation", automationRequest),
  { id: "automation-wait", phase: "automation", part: "coordinator", clear: ["foot", "overInput"], side: "top",
    completed: f => f.made !== null, when: f => f.sent && f.made === null,
    say: t => t("tree:guide.tour.automationWait") },
  { id: "automation-open", phase: "automation", part: "madeAutomation", side: "bottom", align: "start",
    completed: f => f.opened, repeatWhen: f => f.made !== null && !f.opened, when: f => f.made !== null,
    action: { label: t => t("tree:guide.open"), run: (_t, f) => { if (f.made) openAutomation(f.made); } },
    say: t => t("tree:guide.tour.automationOpen") },
  { id: "automation-about", phase: "automation", part: "about", side: "left", align: "start", next: true, when: f => f.opened,
    say: t => t("tree:guide.tour.automationAbout") },
  { id: "automation-on", phase: "automation", part: "turnOn", side: "bottom", align: "start", next: true,
    completed: f => f.enabled, when: f => f.opened,
    say: t => t("tree:guide.tour.automationOn") },
  { id: "automation-end", phase: "automation", part: "input", ...AT_INPUT, align: "end", next: true, when: () => true,
    nextLabel: t => t("tree:guide.finishTour"),
    say: t => t("tree:guide.tour.automationEnd") },
  ...ask("checks", checksRequest),
  { id: "checks-wait", phase: "checks", part: "coordinator", clear: ["foot", "overInput"], side: "top",
    completed: f => f.made !== null, when: f => f.sent && f.made === null,
    say: t => t("tree:guide.tour.checksWait") },
  { id: "checks-open", phase: "checks", part: "madeTask", side: "bottom", align: "start",
    completed: f => f.opened, repeatWhen: f => f.made !== null && !f.opened, when: f => f.made !== null,
    say: t => t("tree:guide.tour.checksOpen") },
  { id: "checks-list", phase: "checks", part: "checkList", clear: ["foot", "overInput"], side: "left",
    completed: f => f.checkOpen, repeatWhen: f => f.opened && !f.checkOpen, when: f => f.opened,
    say: t => t("tree:guide.tour.checksList") },
  { id: "checks-evidence", phase: "checks", part: "evidence", side: "left", align: "start", next: true, when: f => f.checkOpen,
    say: t => t("tree:guide.tour.checksEvidence") },
  { id: "checks-end", phase: "checks", part: "settings", side: "bottom", align: "start", next: true, when: () => true,
    nextLabel: t => t("tree:guide.finishTour"),
    action: { label: t => t("tree:guide.openChecks"), run: () => openSettings("checks") },
    say: t => t("tree:guide.tour.checksEnd") },
];

/**
 * The steps of a screen's guide still to be said, by what it keeps (`seen`): those not said yet, and those with words
 * for coming round again. None left, the guide shows nothing and reads nothing (a phone's, once each step is read; a
 * computer's always has some until it is over).
 */
export const stepsLeft = (guide: GuideId, seen: readonly string[]) =>
  GUIDE.filter(entry => GUIDES[guide].phases.includes(entry.phase) && (!seen.includes(entry.id) || !!entry.repeatWhen));

/**
 * Whether a screen's guide, as `stage` stores it, still has a step left that reads `read` (stepsLeft): asked again just
 * before reading, against what is stored now, so a step put away in another tab, or the guide ended, reads nothing more.
 */
export const stillReads = (guide: GuideId, stage: GuideStage | null, read: GuideRead) =>
  !!stage && stage.stage !== "done" && stepsLeft(guide, stage.seen).some(entry => entry.reads?.includes(read));

export type GuideProgress = { entry: GuideEntry | null; again: boolean; acknowledge: boolean; next: GuideStage };

/** Resolve the head before looking at its target. A missing element only hides its balloon. */
export function advanceGuide(f: GuideFacts, presented: string | null = null): GuideProgress {
  const { stage } = f;
  if (f.doneHere === undefined) return { entry: null, again: false, acknowledge: false, next: stage };
  const steps = GUIDE.filter(step => GUIDES[f.guide].phases.includes(step.phase));
  const seen = new Set(stage.seen);
  const close = hasClose(f.guide) && f.doneHere;
  const reminder = (before: number) => {
    // Prefer the more specific instruction (sending a question answer over sending a generic draft).
    return steps.slice(0, before).reverse().find(step => seen.has(step.id) && step.repeatWhen?.(f)) ?? null;
  };
  let index = Math.max(0, steps.findIndex(step => step.id === stage.cursor));
  for (; index < steps.length; index++) {
    const step = steps[index]!;
    if (seen.has(step.id) || (close && step.phase !== "close")) continue;
    if (step.phase === "close" && (!close || f.drafting)) break;
    if (step.completed?.(f)) {
      seen.add(step.id);
      continue;
    }
    if (step.past?.(f)) continue;
    const goal = !!step.goal?.(f);
    if (goal && stage.active === step.id) {
      seen.add(step.id);
      continue;
    }
    const ready = step.when(f);
    const engaged = (ready && presented === step.id && !goal) || stage.active === step.id;
    const active = engaged ? step.id : undefined;
    const next = progressAt(stage, step, active, [...seen]);
    if (ready) return { entry: step, again: false, acknowledge: goal, next };
    const prior = reminder(index);
    return { entry: prior, again: !!prior, acknowledge: false, next };
  }
  if ((close || isTour(f.guide)) && index === steps.length) return { entry: null, again: false, acknowledge: false, next: { stage: "done", read: true } };
  // Once the first walkthrough has reached the close, familiar hints can accompany subsequent turns.
  const next = progressAt(stage, steps[index], undefined, [...seen]);
  const repeat = f.guide === "computer" ? reminder(index) : null;
  return { entry: repeat ?? null, again: !!repeat, acknowledge: false, next };
}

function progressAt(stage: Exclude<GuideStage, { stage: "done" }>, step: GuideEntry | undefined, active: string | undefined, seen: string[]): Exclude<GuideStage, { stage: "done" }> {
  const progress = { seen, cursor: step?.id, active, finished: stage.finished };
  if (stage.stage === "turn" || (step?.turn && active !== undefined)) return { stage: "turn", ...progress };
  return { stage: "started", at: stage.at, ...progress, ...stage.known && { known: stage.known },
    ...(stage.intro && step?.id === "send" ? { intro: true as const } : {}) };
}

/** Whether a screen's guide starts by itself: on a browser that has never had it, by that screen's rule (GUIDES). */
export const startsGuide = (screen: GuideScreen, stage: GuideStage | null, at: GuideOpening) => stage === null && GUIDES[screen].starts(at);

/** One confirmed completion opens the close. Otherwise every pending read must settle before task steps resume. */
export function finishedHere(states: readonly (string | null | undefined)[]): boolean | undefined {
  if (states.includes("done")) return true;
  return states.includes(undefined) ? undefined : false;
}
