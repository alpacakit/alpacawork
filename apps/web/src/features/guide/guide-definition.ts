import type { TFunction } from "i18next";
import { i18n } from "@alpacawork/i18n";
import { userTurn } from "@alpacawork/contract";
import type { Task } from "@/data/types";
import { inputSetAside, requestFits, requestInDraft } from "@/features/coordinator/editor/draft";
import { notify } from "@/lib/notify";
import { useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import type { GuideStage } from "./guide-state";
import type { GuideRecord, RecordKind } from "./records";

/**
 * A guide is one definition (guides.ts): its steps, how the lists offer it, and what its request makes. Every guide is
 * gone through by the one progression rule here (advanceGuide). The parts its steps point at are the screen's `data-*`;
 * `{kind}` in one is the ID of what the request made of that kind (records.ts).
 */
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
  /** The In progress heading while it is folded over its rows, as it is until first pressed. */
  doingFolded: "[data-inbox-doing-toggle][aria-expanded=false]",
  /** A list row awaiting the person for anything else: a report, mostly. */
  resultRow: '[data-row-turn="result"]',
  /** The detail beside the list, where an open Task is read. */
  detail: ":is([data-inbox-center-pane]:not([data-empty]), [data-reader-mode=sheet])",
  /** The open questions in the detail, in their box: each one's number, what it asks and its choices. */
  asked: "[data-waiting-report-actions]",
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
  /** The row of what a walkthrough's request made: an automation, or a Task. */
  madeAutomation: '[data-automation-row="{automation}"]',
  madeTask: '[data-row="{task}"]',
  /** That Task open in the detail. */
  openTask: '[data-reader-task="{task}"]',
  /** The row of a Task a walkthrough's request made that asks the person, and, with it open, its questions' box. */
  askingRow: '[data-row="{question}"]',
  askingBox: '[data-reader-task="{question}"] [data-waiting-report-actions]',
  /** The open Task's checks, and what the AI wrote with its OK or NG on the open one. */
  checkList: "[data-turn-check-list]",
  evidence: "[data-verdict-note]",
  /**
   * That automation open, its trigger, conditions and actions as read from its code, and what turns it on: its switch,
   * or before the first time a button.
   */
  automationWindow: '[data-automation-window="{automation}"]',
  flow: '[data-automation-window="{automation}"] [data-automation-flow]',
  turnOn: '[data-automation-window="{automation}"] :is([data-automation-toggle], [data-automation-band="before-on"] [data-automation-band-act])',
  /** An open Task's close button, at the head of a phone's sheet of it. */
  sheetClose: "[data-reader-frame-close]",
  /** The check the request registered, in settings' list of checks. */
  madeCheck: '[data-check="{check}"]',
  /** The analysis face's figures, under its tabs. */
  figures: "[data-analysis-tab]",
  /** In settings: the policy of the project the request wrote, and the model order it changed. */
  madePolicy: '[data-policy-project="{policy}"]',
  madeOrder: "[data-model-row]:has([data-model-order='{order}'])",
} as const;
export type GuidePart = keyof typeof PARTS;
/** What a row awaiting the person awaits (its `data-row-turn`): an answer to a question, or anything else (a report). */
export const turnKind = (task: Pick<Task, "ball">): "question" | "result" => userTurn(task.ball)?.reason === "question" ? "question" : "result";
export type GuideSide = "top" | "bottom" | "left" | "right";
/** Where along the part the balloon lines up: its middle, or its start or end (clear of what stands at the other end). */
export type GuideAlign = "start" | "middle" | "end";

/**
 * What a guide reads to choose its step: all of it already on the screen (use-guide.ts gathers it). The rows come from
 * the list in view. A step whose part is not on the screen waits for its target.
 */
export type GuideFacts = {
  /** This browser's stage of the guide; never "done" here (a guide that is over shows nothing). */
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
  /** The guide whose request is in the input, as put in or written on; null for none. */
  asked: string | null;
  /** The input holds writing or files of the person's own, which a request put in takes the place of (for a while). */
  theirs: boolean;
  /** Writing of theirs is set aside on this device, to go back once no walkthrough goes on. */
  aside: boolean;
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
  /**
   * What the guide's request made or changed, by kind (the definition's `makes`): undefined until read, null while nothing
   * new. Once made it stays, `gone` when it is not there any more; a question only while it stands.
   */
  made: Partial<Record<RecordKind, GuideRecord | null>>;
  /** The reply has ended, with no work begun by it still under way, long enough ago for what it changed to be read. */
  settled: boolean;
  /** Whether a step's part (`part` or `until`) is on the screen, in view or scrolled out of it. */
  on: (part: GuidePart) => boolean;
};

/**
 * A role a step's picture of who does what can light (`roles`): the coordinator (the conversation and the input), or a
 * Task's owner; or, as "sent", the way what the person sends goes: to the coordinator, and from it on to a Task's owner.
 */
export type GuideRole = "coordinator" | "owner" | "sent";

/** The kinds of screen: a computer's (a wide screen), and a phone's (a narrow one, touched). */
export type GuideScreen = "computer" | "phone";
/**
 * Which kind of screen this is: a computer's on a wide screen, a phone's on a narrow one touched; neither on a narrow
 * one with a pointer (a window made small on a computer).
 */
export const guideScreen = (narrow: boolean, coarse: boolean): GuideScreen | null => !narrow ? "computer" : coarse ? "phone" : null;
/** What a guide starts by: the screen it is seen on, whether the welcome is on the screen, and the Tasks in the whole workspace. */
export type GuideOpening = { screen: GuideScreen | null; welcome: boolean; tasks: number };

/** What a step reads from outside the screen for itself alone: this browser's own notifications. */
export type GuideRead = "push";

export type GuideStep = {
  id: string;
  /**
   * Said only once a Task the person pressed Done on since the guide began is finished; the steps before it are passed
   * over then.
   */
  closing?: true;
  /**
   * Said in place of whichever step the guide is at, for as long as `when` holds. It is never read nor passed, so it is
   * said again each time, and the guide stays where it was.
   */
  anytime?: true;
  /** The head can be shown now. Otherwise it stays pending. */
  when: (facts: GuideFacts) => boolean;
  part?: GuidePart;
  clear?: readonly GuidePart[];
  side?: GuideSide;
  align?: GuideAlign;
  turn?: boolean;
  /**
   * The part this step asks the person to get to: done once it is on the screen, and said again while it is not (in place
   * of `completed` and `repeatWhen`).
   */
  until?: GuidePart;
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
  /** A step's second button; `primary` where it, not the one that puts the step away, is what the step is for.
   *  `run` answers false when it could not do it, and the step stays. */
  action?: { label: (t: TFunction) => string; run: (t: TFunction, facts: GuideFacts) => boolean | void; primary?: true };
  /** What the input held as the guide began (again) is not the person writing, while this step holds (foundDraft). */
  fresh?: true;
  /** A picture above the words of what changes for the person, and how long the walkthrough takes (in minutes). */
  story?: (t: TFunction) => GuideStory;
  minutes?: number;
  /** What the screen does as the step is put away with its own button. A walkthrough goes back to where it was offered
   *  both as its last look is put away this way, so that its end is said there, and as the end is: the person's own act
   *  may have put that look away, leaving the screen where it was. */
  leave?: () => void;
  say: (t: TFunction, facts: GuideFacts) => string;
  again?: (t: TFunction) => string;
  reads?: readonly GuideRead[];
  roles?: GuideRole;
  picture?: (facts: GuideFacts) => GuidePicture;
};

/** How the lists (How to use, the next steps) offer a guide, and start it. */
export type GuideOffer = {
  /** The trouble it takes away, and what the person gets. */
  trouble: (t: TFunction) => string;
  gain: (t: TFunction) => string;
  /** About how long it takes, in minutes. */
  minutes: number;
  /** A second way into the same thing, offered where `useShown` says: it puts `request` in the input. */
  also?: { useShown: () => boolean | undefined; label: (t: TFunction) => string; request: (t: TFunction) => string };
};

export type GuideDefinition = {
  /** Also names its stage on this browser. */
  id: string;
  /**
   * A walkthrough from a request to its end (`course`): one goes on at a time. Or a word said in passing (`hint`): it is
   * kept while a walkthrough goes on, and is not said meanwhile.
   */
  kind: "course" | "hint";
  /** The one kind of screen it is shown on; any, without. */
  on?: GuideScreen;
  /**
   * When it starts by itself on a browser that never had it (without this, only the person starts it). A walkthrough
   * does so only while none was ever started here.
   */
  starts?: (at: GuideOpening) => boolean;
  offer?: GuideOffer;
  /** Puts up the screen it starts on, where that is not the page's own. */
  screen?: () => void;
  /** The kinds of thing its request makes or changes (records.ts); the first is what the walkthrough waits for. */
  makes?: readonly RecordKind[];
  /** In the order they are said. */
  steps: readonly GuideStep[];
};

/**
 * A picture a step can show under its words (`picture`): answering on a phone by a swipe, which sends a question's
 * answer or finishes a report's Task.
 */
export type GuidePicture = "send" | "done";

/**
 * What a walkthrough changes for the person, as a picture (StoryPicture): what they do again and again `now`, and the
 * same work `then`, under the `rule` registered once (none where only who does it changes); or the steps of a way of
 * working, one after another (`flow`).
 */
export type StoryCard = { title: string; note?: string };
export type GuideStory = { now: readonly StoryCard[]; rule?: StoryCard; then: readonly StoryCard[] } | { flow: readonly string[] };

/**
 * A part's selector, with each `{kind}` in it filled with the ID of what was made of that kind; null while there is
 * none, so it points at nothing.
 */
export function partSelector(part: GuidePart, made: GuideFacts["made"]): string | null {
  let filled = true;
  const selector = PARTS[part].replace(/\{(\w+)\}/g, (_, kind: RecordKind) => {
    const id = made[kind]?.id;
    filled &&= !!id;
    return id ?? "";
  });
  return filled ? selector : null;
}

/**
 * Every step at the input stands clear of the foot, what stands in the row over it, the conversation's panel while it is
 * open, and the detail: what is read and pressed there stays seen.
 */
export const AT_INPUT = { clear: ["foot", "overInput", "panel", "detail"], side: "top" } as const;

/** Closes what lies over the page's own screen: settings, an open Task or automation, and a face other than the list. */
export function showHome(then?: () => void) {
  useDialogStore.getState().close(() => {
    const view = useViewStore.getState();
    if (view.reader.open || view.automation) view.closeReader();
    useViewStore.getState().showAutomations(null);
    then?.();
  });
}
/**
 * Shows the page's own screen with a request a screen offers to ask put in its input, and says so when the person's
 * writing is set aside for it. False when it cannot be put in now.
 */
export function askOnHome(request: string): boolean {
  if (!requestFits()) return false;
  showHome(() => { requestAnimationFrame(() => {
    if (requestInDraft(request) && inputSetAside.get()) notify.info(i18n.t("tree:guide.draftAside"), { from: "coordinator" });
  }); });
  return true;
}
/** A step's words, followed by what becomes of the person's own writing while it is, or is about to be, set aside. */
export const withDraftKept = (t: TFunction, words: string, kept: boolean) => kept ? t("tree:guide.draftKept", { words }) : words;

/** A step looking at what was made; `of`: which kind of it, where not the first. */
type Look = Omit<GuideStep, "when"> & { part: GuidePart; when?: GuideStep["when"]; of?: RecordKind };
/**
 * A feature's walkthrough, the same shape for every one: what it changes is said, with a picture (`intro`); what will be
 * asked (`ask`), which its button puts in the input (`request`); sending it; the wait; the person opens what the reply
 * made or changed (`open`) and looks at it (`looks`); and, back on the page's own screen, what has changed for them
 * (`end`). Where the reply brought nothing to open, the wait offers to finish there, and the person may ask again
 * instead. Where what it made is gone since, the steps looking at it are passed over, and the end says so when that is
 * the last of `makes` (what stays for the person).
 */
export function tour({ id, offer, screen, request, story, intro, ask, wait, makes, open, looks, end }: {
  id: string;
  offer: GuideOffer;
  screen?: () => void;
  request: (t: TFunction) => string;
  story: (t: TFunction) => GuideStory;
  intro: (t: TFunction) => string;
  ask: (t: TFunction) => string;
  wait: (t: TFunction) => string;
  makes: readonly [RecordKind, ...RecordKind[]];
  /** `run`, where one button gets there. */
  open: Pick<GuideStep, "part" | "side" | "align" | "say"> & { until: GuidePart; run?: (made: GuideRecord) => void };
  looks: readonly Look[];
  end: Pick<GuideStep, "say" | "action">;
}): GuideDefinition {
  const { run, ...pointed } = open;
  const [kind] = makes;
  const lasting = makes[makes.length - 1]!;
  const gone = (of: RecordKind, f: GuideFacts) => !!f.made[of]?.gone;
  /** What it made is being worked on again (a fix asked for), and is waited for once more. */
  const redoing = (f: GuideFacts) => !!f.made[kind]?.pending;
  const finish = (t: TFunction) => t("tree:guide.finishTour");
  /** The request was answered and nothing it was to make or change came of it. */
  const cameToNothing = (f: GuideFacts) => f.sent && f.settled && !f.made[kind];
  /** Its own request is in the input. */
  const asked = (f: GuideFacts) => f.asked === id;
  // A question that came back is the person's to answer before anything more happens; not while what they just sent is
  // still with the coordinator, which is how an answer travels.
  const asking = { anytime: true, say: (t: TFunction) => t("tree:guide.tour.asked") } as const;
  return { id, kind: "course", offer, screen, makes: [...makes, "question"], steps: [
    { id: `${id}-intro`, part: "input", ...AT_INPUT, align: "end", story, minutes: offer.minutes,
      completed: f => f.sent, when: () => true, next: true, nextLabel: t => t("tree:guide.start"), say: intro },
    // Its request put in the input (nothing is read or made until it is sent), then sending it.
    { id: `${id}-ask`, part: "input", ...AT_INPUT, align: "end",
      completed: f => asked(f) || f.sent, repeatWhen: f => !asked(f) && !f.sent, when: f => !asked(f) && !f.sent,
      action: { label: t => t("tree:guide.fillRequest"), run: t => requestInDraft(request(t), id) },
      say: (t, f) => withDraftKept(t, ask(t), f.theirs || f.aside) },
    { id: `${id}-send`, part: "send", clear: ["words", "overInput", "panel"], side: "right",
      completed: f => f.sent, repeatWhen: f => asked(f) && !f.sent, when: asked,
      say: (t, f) => withDraftKept(t, t("tree:guide.tour.send"), f.aside) },
    { id: `${id}-wait`, part: "coordinator", clear: ["foot", "overInput"], side: "top",
      completed: f => !!f.made[kind], repeatWhen: redoing, when: f => f.sent && !f.made[kind],
      next: cameToNothing, nextLabel: finish, leave: showHome, say: (t, f) => cameToNothing(f) ? t("tree:guide.tour.nothing") : wait(t) },
    // A Task the request made may ask back: its question, or its row while the question is not open.
    { id: `${id}-asked`, ...asking, part: "askingBox", clear: ["detail", "foot", "overInput"], side: "left", align: "start",
      when: f => !f.busy && f.on("askingBox") },
    { id: `${id}-asking`, ...asking, part: "askingRow", side: "bottom", align: "start", when: f => !f.busy && !!f.made.question },
    // Finished at the wait, the steps about what was made are passed over.
    { id: `${id}-open`, ...pointed, past: f => cameToNothing(f) || gone(kind, f), when: f => !!f.made[kind] && !gone(kind, f) && !redoing(f),
      ...run && { action: { label: (t: TFunction) => t("tree:guide.open"), run: (_t: TFunction, f: GuideFacts) => { const made = f.made[kind]; if (made) run(made); } } } },
    ...looks.map(({ of = kind, when = (f: GuideFacts) => f.on(look.part), ...look }, at): GuideStep => ({ ...look, when: f => !redoing(f) && when(f),
      past: f => cameToNothing(f) || gone(of, f) || !!look.past?.(f), ...at === looks.length - 1 && { leave: showHome } })),
    { id: `${id}-end`, part: "input", ...AT_INPUT, align: "end", past: cameToNothing, when: () => true,
      next: true, nextLabel: finish, leave: showHome, ...end,
      say: (t, f) => gone(lasting, f) ? t("tree:guide.tour.cleared") : end.say(t, f) },
  ] };
}

const completed = (step: GuideStep, f: GuideFacts) => step.until ? f.on(step.until) : !!step.completed?.(f);
const comesRound = (step: GuideStep, f: GuideFacts) => step.until ? !f.on(step.until) && step.when(f) : !!step.repeatWhen?.(f);

/** Whether a guide has a close: only there are the Tasks Done is pressed on kept and read (finishedHere). */
export const hasClose = (guide: GuideDefinition) => guide.steps.some(step => step.closing);

/**
 * The steps of a guide still to be said, by what it keeps (`seen`): those not said yet, and those with words for coming
 * round again. None left, the guide is over (advanceGuide).
 */
export const stepsLeft = (guide: GuideDefinition, seen: readonly string[]) =>
  guide.steps.filter(step => !seen.includes(step.id) || !!step.repeatWhen || !!step.until);

/**
 * Whether a guide, as `stage` stores it, still has a step left that reads `read` (stepsLeft): asked again just before
 * reading, against what is stored now, so a step put away in another tab, or the guide ended, reads nothing more.
 */
export const stillReads = (guide: GuideDefinition, stage: GuideStage | null, read: GuideRead) =>
  !!stage && stage.stage !== "done" && stepsLeft(guide, stage.seen).some(step => step.reads?.includes(read));

export type GuideProgress = { entry: GuideStep | null; again: boolean; acknowledge: boolean; next: GuideStage };

/** Nothing is said while what the person sent can still be taken back; the guide goes on meanwhile all the same. */
export function advanceGuide(guide: GuideDefinition, f: GuideFacts, presented: string | null = null): GuideProgress {
  const progress = headOf(guide, f, presented);
  return f.soon ? { ...progress, entry: null, again: false, acknowledge: false } : progress;
}

/** Resolve the head before looking at its target. A missing element only hides its balloon. */
function headOf(guide: GuideDefinition, f: GuideFacts, presented: string | null): GuideProgress {
  const { stage } = f;
  if (f.doneHere === undefined) return { entry: null, again: false, acknowledge: false, next: stage };
  const { steps } = guide;
  const interrupting = steps.find(step => step.anytime && step.when(f));
  if (interrupting) return { entry: interrupting, again: false, acknowledge: false, next: stage };
  const seen = new Set(stage.seen);
  const close = f.doneHere && hasClose(guide);
  const reminder = (before: number) => {
    // Prefer the more specific instruction (sending a question answer over sending a generic draft).
    return steps.slice(0, before).reverse().find(step => seen.has(step.id) && comesRound(step, f)) ?? null;
  };
  let index = Math.max(0, steps.findIndex(step => step.id === stage.cursor));
  for (; index < steps.length; index++) {
    const step = steps[index]!;
    if (step.anytime || seen.has(step.id) || (close && !step.closing)) continue;
    if (step.closing && (!close || f.drafting)) break;
    if (completed(step, f)) {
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
  // Each step of it read or passed over (a closing one only once a confirmed completion has opened the close).
  if (index === steps.length) return { entry: null, again: false, acknowledge: false, next: { stage: "done", read: true } };
  // Before the close, familiar hints can accompany subsequent turns.
  const next = progressAt(stage, steps[index], undefined, [...seen]);
  const repeat = reminder(index);
  return { entry: repeat, again: !!repeat, acknowledge: false, next };
}

function progressAt(stage: Exclude<GuideStage, { stage: "done" }>, step: GuideStep | undefined, active: string | undefined, seen: string[]): Exclude<GuideStage, { stage: "done" }> {
  const progress = { seen, cursor: step?.id, active, finished: stage.finished, ...stage.read && { read: stage.read } };
  if (stage.stage === "turn" || (step?.turn && active !== undefined)) return { stage: "turn", ...progress };
  return { stage: "started", at: stage.at, ...progress, ...stage.known && { known: stage.known }, ...stage.made && { made: stage.made },
    ...(stage.intro && step?.fresh ? { intro: true as const } : {}) };
}

/**
 * Whether a guide starts by itself: on a browser that has never had it, by its own rule; a walkthrough only while none
 * was ever started here (`begun`).
 */
export const startsGuide = (guide: GuideDefinition, stage: GuideStage | null, at: GuideOpening, begun: boolean) =>
  stage === null && !(guide.kind === "course" && begun) && !!guide.starts?.(at);

/** One confirmed completion opens the close. Otherwise every pending read must settle before task steps resume. */
export function finishedHere(states: readonly (string | null | undefined)[]): boolean | undefined {
  if (states.includes("done")) return true;
  return states.includes(undefined) ? undefined : false;
}
