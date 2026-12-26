import type { TFunction } from "i18next";
import { userTurn } from "@alpacawork/contract";
import type { Task } from "@/data/types";
import { exampleInDraft } from "@/features/coordinator/editor/draft";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import { openAutomation, openAutomationsList } from "@/features/automations/open";
import { openAnalysis } from "@/features/analysis/open";
import { useConversation } from "@/features/coordinator/coordinator";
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
  label: ":is([data-coordinator-capsule], [data-composer-frame]) [data-label=task] [data-label-face]",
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
  /**
   * An open automation's trigger, conditions and actions as read from its code, and what turns it on: its switch, or
   * before the first time a button.
   */
  flow: "[data-automation-flow]",
  turnOn: '[data-automation-toggle], [data-automation-band="before-on"] [data-automation-band-act]',
  /** The open Task's checks, and what the AI wrote with its OK or NG on the open one. */
  checkList: "[data-turn-check-list]",
  evidence: "[data-verdict-note]",
  /** An open Task's close button, at the head of a phone's sheet of it. */
  sheetClose: "[data-reader-frame-close]",
  /** The check a tour's request registered (`{check}` is its ID), in settings' list of checks. */
  madeCheck: '[data-check="{check}"]',
  /** The analysis face's figures, under its tabs. */
  figures: "[data-analysis-tab]",
  /** In settings: the policy of the project a tour wrote (`{made}` is its ID), and the model order it changed. */
  madePolicy: '[data-policy-project="{made}"]',
  madeOrder: "[data-model-row]:has([data-model-order='{made}'])",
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
   * Notifications are off on this browser, as it has itself made sure (pushOff): false whenever that is not made sure,
   * and when no step left reads it; undefined while it is being read.
   */
  pushOff: boolean | undefined;
  /** Settings hold the guide to the phone here (not on a touch screen). */
  apps: boolean;
  /** What the tour's request made or changed, once it has (use-guide.ts TOUR_SOURCES says what that is for each). */
  made: string | null;
  /** The reply has ended, with no work begun by it still under way, long enough ago for what it changed to be read. */
  settled: boolean;
  /** That is open on the screen, the automation is on, and one of the Task's checks is open. */
  opened: boolean; enabled: boolean; checkOpen: boolean;
  /**
   * The check to reuse that what was made registered, and its project: null when it registered none, undefined until
   * read; and whether settings list the checks.
   */
  check: { id: string; project: string } | null | undefined; checksListed: boolean;
};

/**
 * A role a step's picture of who does what can light (`roles`): the coordinator (the conversation and the input), or a
 * Task's owner; or, as "sent", the way what the person sends goes: to the coordinator, and from it on to a Task's owner.
 */
export type GuideRole = "coordinator" | "owner" | "sent";

/** The part of a walkthrough that a step belongs to. The table itself sets presentation order. */
export type GuidePhase = "task" | "close" | "phone" | GuideTour;

/** The kinds of screen with a guide of their own: a computer's (a wide screen), and a phone's (a narrow one, touched). */
export type GuideScreen = "computer" | "phone";
/**
 * The walkthroughs of one feature, shown only when the person starts them, on any screen, in the order they are offered:
 * the order work goes in.
 */
export const TOURS = ["policy", "checks", "model", "automation", "analysis"] as const;
export type GuideTour = typeof TOURS[number];
export type GuideId = GuideScreen | GuideTour;
export const isTour = (guide: GuideId): guide is GuideTour => (TOURS as readonly string[]).includes(guide);
/** Whether How to use can start a guide again: all but a phone's own, which it does not offer. */
export const replayable = (guide: GuideId) => guide !== "phone";
/**
 * Which guide a screen shows: a computer's on a wide screen, a phone's on a narrow one touched; none on a narrow one with
 * a pointer (a window made small on a computer).
 */
export const guideScreen = (narrow: boolean, coarse: boolean): GuideScreen | null => !narrow ? "computer" : coarse ? "phone" : null;
/** What a guide starts by: the screen it is seen on, whether the welcome is on the screen, and the Tasks in the whole workspace. */
export type GuideOpening = { screen: GuideScreen | null; welcome: boolean; tasks: number };
/**
 * Each guide: the phases it includes; and when it starts by itself on a browser that has never had it (a tour never does;
 * a computer's guide begun on a phone goes on on a computer, and the welcome says so). Each is over once read to its
 * end (advanceGuide).
 */
export const GUIDES: Record<GuideId, { phases: readonly GuidePhase[]; starts: (at: GuideOpening) => boolean }> = {
  // A new person's first look: on the welcome, with no Task in the whole workspace (not someone with work elsewhere
  // opening an empty project). Shown again from How to use.
  computer: { phases: ["task", "close"], starts: at => at.welcome && at.tasks === 0 },
  // The first look on a phone, whatever was done on a computer.
  phone: { phases: ["phone"], starts: at => at.screen === "phone" },
  ...Object.fromEntries(TOURS.map(tour => [tour, { phases: [tour], starts: () => false }])) as unknown as Record<GuideTour, { phases: readonly GuidePhase[]; starts: () => boolean }>,
};

/** What a step reads from outside the screen for itself alone: this browser's own notifications. */
export type GuideRead = "push";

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
  next?: boolean | ((facts: GuideFacts) => boolean);
  /** What the button that puts the step away says, where "Next" would not fit. */
  nextLabel?: (t: TFunction) => string;
  /** A step's second button; `primary` where it, not the one that puts the step away, is what the step is for. */
  action?: { label: (t: TFunction) => string; run: (t: TFunction, facts: GuideFacts) => void; primary?: true };
  /** What the input held as the guide began (again) is not the person writing, while this step holds (foundDraft). */
  fresh?: true;
  /** A picture above the words of what changes for the person, and how long the walkthrough takes (in minutes). */
  story?: (t: TFunction) => GuideStory;
  minutes?: number;
  /** What the screen does as the step is put away with its own button. A tour goes back to where it was offered both
   *  as its last look is put away this way, so that its end is said there, and as the end is: the person's own act may
   *  have put that look away, leaving the screen where it was. */
  leave?: () => void;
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

/**
 * What a tour changes for the person, as a picture (StoryPicture): what they do again and again `now`, and the same work
 * `then`, under the `rule` registered once (none where only who does it changes); or the steps of a way of working, one
 * after another (`flow`).
 */
export type StoryCard = { title: string; note?: string };
export type GuideStory = { now: readonly StoryCard[]; rule?: StoryCard; then: readonly StoryCard[] } | { flow: readonly string[] };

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
/** Over the input while a Task is read beside it: the row with Done stays seen, and a balloon too wide to stay off the
 *  detail reaches over that instead. */
const OVER_ROW = { clear: ["foot", "overInput", "panel"], side: "top", align: "start" } as const;
/** Whether a screen's guide has a close: only there are the Tasks Done is pressed on kept and read (finishedHere). */
export const hasClose = (guide: GuideId) => GUIDES[guide].phases.includes("close");
/** What a swipe of the open card does, in the screen's own words: Done, and the hold swipe's. */
const swipeWords = (t: TFunction) => ({ finish: finish(t), hold: t("reader:swipe.hold") });

const existingWork = (f: GuideFacts) => f.tasks > 0 && !f.stage.cursor && !(f.stage.stage === "started" && f.stage.intro);
const hasRow = (f: GuideFacts) => f.working + f.questions + f.results > 0;
const reportInstead = (f: GuideFacts) => !f.unknownReviews && f.questions === 0 && f.results > 0;

/** A tour's request was answered and nothing it was to make or change came of it. */
export const cameToNothing = (f: GuideFacts) => f.sent && f.settled && f.made === null;

/** The requests the features' empty screens show and put in the input. */
export const automationRequest = (t: TFunction) => t("tree:guide.automationRequest");
export const conversationRequest = (t: TFunction) => t("tree:guide.conversationRequest");
/**
 * What each tour is offered with: about how long it takes (in minutes), the request it puts in the input, and the screen
 * it starts on where that is not the page's own.
 */
export const TOUR_OFFERS: Record<GuideTour, { minutes: number; request: (t: TFunction) => string; screen?: () => void }> = {
  policy: { minutes: 2, request: t => t("tree:guide.policyRequest") },
  checks: { minutes: 3, request: t => t("tree:guide.checksRequest") },
  model: { minutes: 2, request: t => t("tree:guide.modelRequest") },
  automation: { minutes: 3, request: automationRequest, screen: openAutomationsList },
  analysis: { minutes: 3, request: t => t("tree:guide.analysisRequest") },
};

/** Closes what lies over the page's own screen: settings, an open Task or automation, and a face other than the list. */
export function showHome(then?: () => void) {
  useDialogStore.getState().close(() => {
    const view = useViewStore.getState();
    if (view.reader.open || view.automation) view.closeReader();
    useViewStore.getState().showAutomations(null);
    then?.();
  });
}
/** Shows the page's own screen with `request` put in its input. */
export const askOnHome = (request: string) => showHome(() => { requestAnimationFrame(() => exampleInDraft(request)); });

type Look = Omit<GuideEntry, "phase" | "when"> & { when?: GuideEntry["when"] };
/**
 * A tour, the same shape for every feature: what it changes is said, with a picture (`intro`); what will be asked
 * (`ask`), which its button puts in the input; sending it; the wait; what the reply made or changed is opened (`open`)
 * and looked at (`looks`); and, back on the page's own screen, what has changed for the person (`end`). Where the reply
 * brought nothing to open, the wait offers to finish there, and the person may ask again instead.
 */
function tour(name: GuideTour, { story, intro, ask, wait, open, looks, end }: {
  story: (t: TFunction) => GuideStory;
  intro: (t: TFunction) => string;
  ask: (t: TFunction) => string;
  wait: (t: TFunction) => string;
  open: Pick<GuideEntry, "part" | "side" | "align" | "say"> & { run?: (made: string) => void };
  looks: readonly Look[];
  end: Pick<GuideEntry, "say" | "action">;
}): readonly GuideEntry[] {
  const { run, ...pointed } = open;
  const { minutes, request } = TOUR_OFFERS[name];
  const finish = (t: TFunction) => t("tree:guide.finishTour");
  return [
    { id: `${name}-intro`, phase: name, part: "input", ...AT_INPUT, align: "end", fresh: true, story, minutes,
      completed: f => f.sent, when: () => true, next: true, nextLabel: t => t("tree:guide.start"), say: intro },
    // Its request put in the input (nothing is read or made until it is sent), then sending it.
    { id: `${name}-ask`, phase: name, part: "input", ...AT_INPUT, align: "end", fresh: true,
      completed: f => f.drafting || f.sent, repeatWhen: f => !f.drafting && !f.sent, when: f => !f.drafting && !f.sent,
      action: { label: t => t("tree:guide.fillRequest"), run: t => exampleInDraft(request(t)) }, say: ask },
    { id: `${name}-send`, phase: name, part: "send", clear: ["words", "overInput", "panel"], side: "right",
      completed: f => f.sent, repeatWhen: f => f.drafting && !f.sent, when: f => f.drafting,
      say: t => t("tree:guide.tour.send") },
    { id: `${name}-wait`, phase: name, part: "coordinator", clear: ["foot", "overInput"], side: "top",
      completed: f => f.made !== null, when: f => f.sent && f.made === null,
      next: cameToNothing, nextLabel: finish, leave: showHome, say: (t, f) => cameToNothing(f) ? t("tree:guide.tour.nothing") : wait(t) },
    // Finished at the wait, the steps about what was made are passed over.
    { id: `${name}-open`, phase: name, ...pointed, past: cameToNothing,
      completed: f => f.opened, repeatWhen: f => f.made !== null && !f.opened, when: f => f.made !== null,
      ...run && { action: { label: (t: TFunction) => t("tree:guide.open"), run: (_t: TFunction, f: GuideFacts) => { if (f.made) run(f.made); } } } },
    ...looks.map((look, at): GuideEntry => ({ when: f => f.opened, ...look, phase: name, past: f => cameToNothing(f) || !!look.past?.(f),
      ...at === looks.length - 1 && { leave: showHome } })),
    { id: `${name}-end`, phase: name, part: "input", ...AT_INPUT, align: "end", past: cameToNothing, when: () => true,
      next: true, nextLabel: finish, leave: showHome, ...end },
  ];
}

/** Words quoted and repeated on a story's three cards. */
const thrice = (card: StoryCard): readonly StoryCard[] => [card, card, card];

const TOUR_STEPS: Record<GuideTour, readonly GuideEntry[]> = {
  policy: tour("policy", {
    story: t => ({ now: thrice({ title: t("tree:guide.story.request"), note: t("tree:guide.story.answerFirstAsked") }),
      rule: { title: t("tree:guide.story.policy"), note: t("tree:guide.story.answerFirst") }, then: thrice({ title: t("tree:guide.story.request") }) }),
    intro: t => t("tree:guide.tour.policyIntro"),
    ask: t => t("tree:guide.tour.policyAsk"),
    wait: t => t("tree:guide.tour.policyWait"),
    open: { part: "settings", side: "bottom", align: "start", say: t => t("tree:guide.tour.policyOpen"), run: () => openSettings("policy") },
    looks: [{ id: "policy-saved", part: "madePolicy", side: "left", align: "start", next: true, say: t => t("tree:guide.tour.policySaved") }],
    end: { say: t => t("tree:guide.tour.policyEnd") },
  }),
  checks: tour("checks", {
    story: t => ({ now: thrice({ title: t("tree:guide.story.result"), note: t("tree:guide.story.shortenAsked") }),
      rule: { title: t("tree:guide.story.check"), note: t("tree:guide.story.shortEnough") }, then: thrice({ title: t("tree:guide.story.checked") }) }),
    intro: t => t("tree:guide.tour.checksIntro"),
    ask: t => t("tree:guide.tour.checksAsk"),
    wait: t => t("tree:guide.tour.checksWait"),
    open: { part: "madeTask", side: "bottom", align: "start", say: t => t("tree:guide.tour.checksOpen") },
    looks: [
      { id: "checks-list", part: "checkList", clear: ["foot", "overInput"], side: "left",
        completed: f => f.checkOpen, repeatWhen: f => f.opened && !f.checkOpen, say: t => t("tree:guide.tour.checksList") },
      { id: "checks-evidence", part: "evidence", side: "left", align: "start", next: true, when: f => f.checkOpen,
        say: t => t("tree:guide.tour.checksEvidence") },
      // The check registered for next time, in settings; passed over where the reply registered none.
      { id: "checks-register", part: "settings", side: "bottom", align: "start", past: f => f.check === null,
        completed: f => f.checksListed, repeatWhen: f => !!f.check && !f.checksListed, when: f => !!f.check,
        action: { label: t => t("tree:guide.open"), run: (_t, f) => { if (f.check) openSettings("checks", { project: f.check.project, check: f.check.id }); } },
        say: t => t("tree:guide.tour.checksRegister") },
      { id: "checks-registered", part: "madeCheck", side: "bottom", align: "start", next: true, past: f => f.check === null,
        when: f => f.checksListed, say: t => t("tree:guide.tour.checksRegistered") },
    ],
    end: { say: (t, f) => t(f.check === null ? "tree:guide.tour.checksEndNone" : "tree:guide.tour.checksEnd") },
  }),
  model: tour("model", {
    story: t => {
      const works = [t("tree:guide.story.research"), t("tree:guide.story.copy"), t("tree:guide.story.design")] as const;
      const strong = t("tree:guide.story.strong"), fast = t("tree:guide.story.fast");
      return { now: works.map(title => ({ title, note: strong })), then: works.map((title, at) => ({ title, note: at < 2 ? fast : strong })) };
    },
    intro: t => t("tree:guide.tour.modelIntro"),
    ask: t => t("tree:guide.tour.modelAsk"),
    wait: t => t("tree:guide.tour.modelWait"),
    open: { part: "settings", side: "bottom", align: "start", say: t => t("tree:guide.tour.modelOpen"), run: () => openSettings("models") },
    looks: [{ id: "model-set", part: "madeOrder", side: "bottom", align: "end", next: true, say: t => t("tree:guide.tour.modelSet") }],
    end: { say: t => t("tree:guide.tour.modelEnd") },
  }),
  automation: tour("automation", {
    story: t => ({ now: thrice({ title: t("tree:guide.story.morning"), note: t("tree:guide.story.sumUpAsked") }),
      rule: { title: t("tree:guide.story.automation"), note: t("tree:guide.story.daily") }, then: thrice({ title: t("tree:guide.story.summary") }) }),
    intro: t => t("tree:guide.tour.automationIntro"),
    ask: t => t("tree:guide.tour.automationAsk"),
    wait: t => t("tree:guide.tour.automationWait"),
    open: { part: "madeAutomation", side: "bottom", align: "start", say: t => t("tree:guide.tour.automationOpen"), run: id => openAutomation(id) },
    looks: [
      { id: "automation-about", part: "flow", side: "left", align: "start", next: true, say: t => t("tree:guide.tour.automationAbout") },
      { id: "automation-on", part: "turnOn", side: "bottom", align: "start", next: true, completed: f => f.enabled,
        say: t => t("tree:guide.tour.automationOn") },
    ],
    end: { say: (t, f) => t(f.enabled ? "tree:guide.tour.automationEnd" : "tree:guide.tour.automationEndOff") },
  }),
  // The AI reads the same records and settings the screen shows, and proposes; what worked becomes an automation.
  analysis: tour("analysis", {
    story: t => ({ flow: [t("tree:guide.story.records"), t("tree:guide.story.proposal"), t("tree:guide.story.attempt"), t("tree:guide.story.automation")] }),
    intro: t => t("tree:guide.tour.analysisIntro"),
    ask: t => t("tree:guide.tour.analysisAsk"),
    wait: t => t("tree:guide.tour.analysisWait"),
    open: { part: "coordinator", side: "top", say: t => t("tree:guide.tour.analysisOpen"),
      run: () => useConversation.getState().setExpanded(true) },
    looks: [
      { id: "analysis-proposal", part: "panel", side: "right", align: "start", next: true,
        nextLabel: t => t("tree:guide.openAnalysis"), leave: () => { useConversation.getState().setExpanded(false); openAnalysis(); },
        say: t => t("tree:guide.tour.analysisProposal") },
      { id: "analysis-figures", part: "figures", side: "left", align: "start", next: true, when: () => true,
        say: t => t("tree:guide.tour.analysisFigures") },
    ],
    end: { say: t => t("tree:guide.tour.analysisEnd"),
      action: { label: t => t("tree:guide.askWeekly"), primary: true, run: t => askOnHome(t("tree:guide.weeklyRequest")) } },
  }),
};

/** First-time presentation order. Only a completed action or an inapplicable branch can release a waiting step. */
export const GUIDE: readonly GuideEntry[] = [
  { id: "send", phase: "task", part: "input", ...AT_INPUT, align: "end", fresh: true,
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
  { id: "more", phase: "task", turn: true, part: "input", ...OVER_ROW,
    goal: f => f.drafting, when: f => openTurn(f, "result"),
    action: { label: t => t("tree:guide.tryExample"), run: t => exampleInDraft(t("tree:guide.moreExample")) },
    say: t => t("tree:guide.say.more") },
  { id: "label", phase: "task", turn: true, part: "label", ...OVER_ROW,
    past: f => f.open === "result" && !f.labelled || f.busy && !f.drafting, when: f => f.open === "result" && f.drafting && f.labelled,
    say: t => t("tree:guide.say.label") },
  { id: "accept", phase: "task", turn: true, part: "finish", side: "top", align: "end", repeatWhen: f => openTurn(f, "result") && !f.drafting, when: f => openTurn(f, "result") && !f.drafting,
    say: t => t("tree:guide.say.accept", { finish: finish(t) }), again: t => t("tree:guide.again.accept", { finish: finish(t) }) },
  { id: "phone", phase: "close", part: "settings", side: "bottom", align: "end", next: true, picture: () => "send",
    action: { label: t => t("tree:guide.openSteps"), run: () => openSettings("apps") },
    past: f => !f.apps, when: f => f.apps,
    say: t => t("tree:guide.say.phone", { settings: t("chrome:appBar.settings"), apps: t("panels:settings.tabs.apps") }) },
  // Under the grip, past the sheet's head: its close button stays seen.
  { id: "phone-grip", phase: "phone", part: "grip", side: "bottom", clear: ["sheetClose"], next: true,
    when: f => f.open === "question" || f.open === "result",
    say: t => t("tree:guide.say.phoneGrip") },
  { id: "phone-swipe", phase: "phone", part: "taskButtons", clear: ["foot", "coordinator", "asked"], side: "top", align: "end", next: true,
    picture: f => f.open === "question" ? "send" : "done", when: f => f.open === "question" || f.open === "result",
    say: (t, f) => t(f.open === "question" ? "tree:guide.say.phoneQuestion" : "tree:guide.say.phoneResult", swipeWords(t)) },
  { id: "phone-notify", phase: "phone", part: "settingsOverList", side: "bottom", align: "end", next: true, reads: ["push"],
    past: f => f.pushOff === false, when: f => !!f.pushOff && !f.reading,
    action: { label: t => t("tree:guide.openNotifications"), run: () => openSettings("notifications") },
    say: t => t("tree:guide.say.phoneNotify") },
  ...TOURS.flatMap(name => TOUR_STEPS[name]),
];

/**
 * The steps of a screen's guide still to be said, by what it keeps (`seen`): those not said yet, and those with words
 * for coming round again. None left, the guide is over (advanceGuide).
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
  // Each step of it read or passed over (a computer's only once a confirmed completion has opened its close).
  if (index === steps.length) return { entry: null, again: false, acknowledge: false, next: { stage: "done", read: true } };
  // Once the first walkthrough has reached the close, familiar hints can accompany subsequent turns.
  const next = progressAt(stage, steps[index], undefined, [...seen]);
  const repeat = f.guide === "computer" ? reminder(index) : null;
  return { entry: repeat ?? null, again: !!repeat, acknowledge: false, next };
}

function progressAt(stage: Exclude<GuideStage, { stage: "done" }>, step: GuideEntry | undefined, active: string | undefined, seen: string[]): Exclude<GuideStage, { stage: "done" }> {
  const progress = { seen, cursor: step?.id, active, finished: stage.finished };
  if (stage.stage === "turn" || (step?.turn && active !== undefined)) return { stage: "turn", ...progress };
  return { stage: "started", at: stage.at, ...progress, ...stage.known && { known: stage.known },
    ...(stage.intro && step?.fresh ? { intro: true as const } : {}) };
}

/** Whether a screen's guide starts by itself: on a browser that has never had it, by that screen's rule (GUIDES). */
export const startsGuide = (screen: GuideScreen, stage: GuideStage | null, at: GuideOpening) => stage === null && GUIDES[screen].starts(at);

/**
 * Whether this browser has been through a first guide to its end, after which the features are offered. One closed by
 * hand, and work older than the guide, are not.
 */
export const firstGuideRead = (...guides: readonly (GuideStage | null)[]) => guides.some(stage => stage?.stage === "done" && !!stage.read);

/** One confirmed completion opens the close. Otherwise every pending read must settle before task steps resume. */
export function finishedHere(states: readonly (string | null | undefined)[]): boolean | undefined {
  if (states.includes("done")) return true;
  return states.includes(undefined) ? undefined : false;
}
