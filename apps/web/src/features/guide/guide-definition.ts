import type { TFunction } from "i18next";
import { SAMPLE_PROJECT_NAME, userTurn } from "@alpacawork/contract";
import type { Task } from "@/data/types";
import { askInDraft, requestFits, requestInDraft } from "@/features/coordinator/editor/draft";
import { useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import type { GuideStage } from "./guide-state";
import { inPractice } from "./practice";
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
  /** The work under way: its rows, or the In progress heading while it is folded over them. */
  working: '[data-inbox-doing-toggle][aria-expanded=false], [data-row-section="doing"], [data-row-section="todo"], [data-row-section="awaited"]',
  /** The tabs over the list (ListModeBar), each while the list shows another and the screen's own list of them is not up. */
  toReview: '[data-inbox-mode-bar] [data-seg="inbox"]:not([aria-current=true])',
  toAutomations: 'body:not(:has([data-automation-table]:not([inert] *, [aria-hidden=true] *))) [data-inbox-mode-bar] [data-seg="automations"]:not([aria-current=true])',
  /** The automations' own tab, whether or not it is the one shown. */
  automations: '[data-inbox-mode-bar] [data-seg="automations"]',
  /** A list row awaiting the person's answer to a question. */
  questionRow: '[data-row-turn="question"]',
  /** The In progress heading while it is folded over its rows, as it is until first pressed. */
  doingFolded: "[data-inbox-doing-toggle][aria-expanded=false]",
  /** A list row awaiting the person for anything else: a report, mostly. */
  resultRow: '[data-row-turn="result"]',
  /** The detail beside the list, where an open Task is read. */
  detail: ":is([data-inbox-center-pane]:not([data-empty]), [data-reader-mode=sheet])",
  /** What an AI is doing now on the Task open in the detail. */
  openWork: "[data-reader-task] [data-working-row]",
  /** The open questions in the detail, in their box: each one's number, what it asks and its choices. */
  asked: "[data-waiting-report-actions]",
  /** Done, which accepts a report, once it can be pressed. */
  finish: "[data-task-done]:not(:disabled)",
  /** The project's name (a phone's menu button), whose menu holds the settings. */
  settings: '[data-guide-part="settings"]',
  /** That button while no Task is open in the detail: the list is what is seen under it. */
  settingsOverList: 'body:not(:has(:is([data-inbox-center-pane]:not([data-empty]), [data-reader-mode=sheet]))) [data-guide-part="settings"]',
  /** The row of what a walkthrough's request made: an automation, or a Task. */
  madeAutomation: ':is([data-automation-row], [data-row])[data-motion-key="{automation}"]',
  madeTask: '[data-row="{task}"]',
  /** That Task open in the detail. */
  openTask: '[data-reader-task="{task}"]',
  /** The row of a Task a walkthrough's request made that asks the person, and, with it open, its questions' box. */
  askingRow: '[data-row="{question}"]',
  askingBox: '[data-reader-task="{question}"] [data-waiting-report-actions]',
  /** The row of a Task its request made whose work stopped on a failure, in the list or in the automation open over it. */
  failedRow: '[data-row="{failed}"], [data-automation-window] [data-run-task="{failed}"]',
  openFailed: '[data-reader-task="{failed}"]',
  /** The open Task's checks. */
  checkList: "[data-turn-check-list]",
  /** Done on the Task a walkthrough's request made, open in the detail. */
  finishMade: 'body:has([data-reader-task="{task}"]) [data-task-done]:not(:disabled)',
  /** The mark at the input's foot that lists the snippets; the input itself while it is folded. */
  snippetMark: '[data-composer-frame] [data-input-trigger=";"], [data-coordinator-capsule]',
  /** That automation open, and on it its trigger, conditions and actions as read from its code. */
  automationWindow: '[data-automation-window="{automation}"]',
  flow: '[data-automation-window="{automation}"] [data-automation-flow]',
  /** What tries that automation once, while no run of it goes on; the dialog it opens says the rest itself. */
  tryOut: '[data-automation-window="{automation}"]:not(:has([data-result="active"])) [data-automation-try]',
  /**
   * The row of the Task an automation made: in the list, or, with that automation open over it, its result's or the one
   * in that result's record; and that Task open.
   */
  sentRow: '[data-row="{delivered}"], [data-automation-window="{automation}"] :is([data-automation-run], [data-run-task="{delivered}"])',
  openSent: '[data-reader-task="{delivered}"]',
  finishSent: 'body:has([data-reader-task="{delivered}"]) [data-task-done]:not(:disabled)',
  /** The list a mark typed in that box opens, while something is chosen from it. */
  choosing: "[data-trigger-list]",
  /** The analysis face's figures, under its tabs. */
  figures: "[data-analysis-tab]",
  /**
   * Where How to use goes on: the place the person is at in its contents, or the strip they are folded to; closed, the
   * project's name, whose menu opens it.
   */
  howToUse: "[data-course-place], [data-course-strip], body:not(:has([data-course-contents], [data-course-strip])) [data-project-trigger]",
  /** In settings: what the request registered or changed, or the list it is in. */
  madeSnippet: '[data-snippet="{snippet}"]',
  madePolicy: "#project-policy",
  checkCatalog: "[data-check-catalog]",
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
  /** The server says a Task the person pressed Done on since the guide began is finished, or undefined while that confirmation is pending. */
  doneHere: boolean | undefined;
  /** Listed review rows whose projection has not arrived yet. */
  unknownReviews: boolean;
  /** A request went to the coordinator after the guide started. */
  sent: boolean;
  /** The coordinator is still on what the person sent (about to send, handing over, or working on it). */
  busy: boolean;
  /** What was last sent failed, with nothing more on its way: the Tasks it left may have nobody on them. */
  failed: boolean;
  /** The coordinator does not have what the person sent yet: it can still be taken back ("about to send"), or is on its way. */
  soon: boolean;
  /** The practice project, where some guides are gone through, is not the one in view (or is not there at all). */
  away: boolean;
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
  /**
   * What the guide's request made or changed, by kind (the definition's `makes`): undefined until read, null while nothing
   * new. Once made it stays, `gone` when it is not there any more; what awaits the person (PASSING) only while it does.
   */
  made: Partial<Record<RecordKind, GuideRecord | null>>;
  /** The reply has ended, with no work begun by it still under way, long enough ago for what it changed to be read. */
  settled: boolean;
  /** What was sent was answered, and no Task made since the guide began is left (none was, or it was stopped or put on hold), long enough ago for one finished to be read. */
  lost: boolean;
  /** Whether one of the steps' parts (`part`, `until` or `clear`) is on the screen, in view or scrolled out of it. */
  on: (part: GuidePart) => boolean;
};

/** How far along someone is who is offered a guide, in the order they are gone through. */
export const GUIDE_LEVELS = ["first", "rules", "hands-off"] as const;
export type GuideLevel = typeof GUIDE_LEVELS[number];

/** What a step's picture of who does what lights: a Task's owner, or the way what the person sends goes, to the coordinator and from it on to an owner. */
export type GuideRole = "owner" | "sent";

/** The kinds of screen: a computer's (a wide screen), and a phone's (a narrow one, touched). */
export type GuideScreen = "computer" | "phone";
/**
 * Which kind of screen this is: a computer's on a wide screen, a phone's on a narrow one touched; neither on a narrow
 * one with a pointer (a window made small on a computer).
 */
export const guideScreen = (narrow: boolean, coarse: boolean): GuideScreen | null => !narrow ? "computer" : coarse ? "phone" : null;
/** Whether a guide's steps are said on this kind of screen. */
export const saidOn = (guide: GuideDefinition, screen: GuideScreen | null) => !guide.on || guide.on === screen;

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
   * said again each time, and the guide stays where it was. Once the person got to its `until`, nothing is said there.
   */
  anytime?: true;
  /** Said whatever project is in view: it asks for nothing there, and points at nothing of the guide's own. */
  anywhere?: true;
  /** The head can be shown now. Otherwise it stays pending. */
  when: (facts: GuideFacts) => boolean;
  part?: GuidePart;
  /** The tab its part stands under: while another is shown and the part is not seen, that tab is pointed at instead. */
  tab?: keyof typeof TABS;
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
  next?: boolean | ((facts: GuideFacts) => boolean);
  /** What the button that puts the step away says, where "Next" would not fit. */
  nextLabel?: (t: TFunction) => string;
  /** A step's second button; `primary` where it, not the one that puts the step away, is what the step is for.
   *  `run` answers false when it could not do it, and the step stays. */
  action?: { label: (t: TFunction) => string; run: (t: TFunction, facts: GuideFacts) => boolean | void; primary?: true };
  /** What the input held as the guide began (again) is not the person writing, while this step holds (foundDraft). */
  fresh?: true;
  /**
   * A new round of asking begins here: as the guide reaches it, what was sent and what was there so far count as before
   * it, and these kinds are waited for anew (newRound).
   */
  begins?: readonly RecordKind[];
  /** The guide ends here, beside where How to use goes on (atEnd). */
  last?: true;
  /**
   * The kind of thing whose Task this step has the person finish. Finished by Done pressed on this page, the page's own
   * screen is shown again, once: neither another tab nor a later load of the page puts away what is read there.
   * A report open beside the automations stays until the end step is put away: the reader keeps no Done pressed there.
   */
  closes?: RecordKind;
  /** What the screen does as the step is put away with its own button. */
  leave?: () => void;
  say: (t: TFunction, facts: GuideFacts) => string;
  again?: (t: TFunction, facts: GuideFacts) => string;
  reads?: readonly GuideRead[];
  /** Its picture of answering on a phone by a swipe (PhoneSwipePicture). */
  swipe?: true;
  /** Its picture of who does what (RolesPicture), and what is lit in it. */
  roles?: GuideRole;
};

/** How the lists (How to use, the next steps) offer a guide, and start it. */
export type GuideOffer = {
  level: GuideLevel;
  /** The feature it is about, by the name the app gives it, and what that is for, in two sentences at most. */
  name: (t: TFunction) => string;
  what: (t: TFunction) => string;
  /** About how long it takes, in minutes. */
  minutes: number;
  /** What it asks for, to send from a kind of screen its steps are not said on; without it, it is not offered there. */
  request?: (t: TFunction) => string;
  /** Further things to ask for on the same subject: each puts its `request` in the input. */
  tips?: readonly GuideTip[];
};
export type GuideTip = { label: (t: TFunction) => string; request: (t: TFunction) => string };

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
  /** It starts by itself, on the kind of screen it is said on, on a browser that never had it; only the person starts any other. */
  unasked?: true;
  offer?: GuideOffer;
  /** What is put in the input as it starts, to be sent first; without it, its first step's button puts it there. */
  opens?: (t: TFunction) => string;
  /** Puts up the screen it starts on, where that is not the page's own. */
  screen?: () => void;
  /**
   * It is gone through in the practice project, so nothing it sets touches the person's own work: while another is in
   * view, this is said in place of any step but those said anywhere.
   */
  practice?: GuideStep;
  /** What it was for came of it, so reading it to its end clears it; always, without. */
  achieved?: (facts: GuideFacts) => boolean;
  /** The kinds of thing its request makes or changes (records.ts); the first is what the walkthrough waits for. */
  makes?: readonly RecordKind[];
  /** In the order they are said. */
  steps: readonly GuideStep[];
};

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
 * open, the detail, and the list a mark opens: what is read and pressed there stays seen.
 */
export const AT_INPUT = { clear: ["foot", "overInput", "panel", "detail", "choosing"], side: "top" } as const;

/** What is said, and where it stands. */
type Said = Pick<GuideStep, "say"> & Partial<Pick<GuideStep, "part" | "clear" | "side" | "align">>;
/** A guide's last words stand beside where How to use goes on, unless what they are about is elsewhere. */
export const atEnd = (id: string, end: Said & Partial<Pick<GuideStep, "when">>) =>
  ({ id, part: "howToUse", side: "right", align: "start", when: () => true, last: true, anywhere: true, ...end }) as const satisfies GuideStep;

/** Closes what lies over the page's own screen: settings, an open Task or automation, and a face other than the list. */
export function showHome(then?: () => void) {
  const dialogs = useDialogStore.getState();
  dialogs.close();
  dialogs.closeSettings(() => {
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
  showHome(() => { requestAnimationFrame(() => askInDraft(request)); });
  return true;
}
/** Puts a walkthrough's request in the input. Tried `again`, it says so: the same words alone would be taken for the request made before, sent twice. */
export const putRequest = (t: TFunction, request: (t: TFunction) => string, id: string, again: boolean) =>
  requestInDraft(again ? `${t("tree:guide.againRequest")}\n${request(t)}` : request(t), id);
/** A step's words, followed by what becomes of the person's own writing while it is, or is about to be, set aside. */
export const withDraftKept = (t: TFunction, words: string, kept: boolean) => kept ? t("tree:guide.draftKept", { words }) : words;

/** What a guide gone through in the practice project says while another is in view (GuideDefinition.practice). */
export const wayToPractice = (id: string): GuideStep => ({ id: `${id}-away`, part: "input", ...AT_INPUT, align: "end", when: () => true,
  action: { label: t => t("tree:guide.toPractice"), run: () => inPractice(), primary: true }, say: t => t("tree:guide.tour.away", { project: SAMPLE_PROJECT_NAME }) });

/** Where questions and results arrive, by the name of the tab a person looks for it on (ListModeBar). */
export const reviewTab = (t: TFunction) => t("ui:inbox.reviewHeading");
/** The tabs of the list a step's part may stand under, and what points at each. */
const TABS = {
  inbox: { part: "toReview", name: reviewTab },
  automations: { part: "toAutomations", name: (t: TFunction) => t("ui:inbox.view.automations") },
} as const satisfies Record<string, { part: GuidePart; name: (t: TFunction) => string }>;
/** The parts a step waits for or stands clear of, looked for on the screen while its guide goes on. */
export const partsOf = ({ part, until, clear = [], tab }: GuideStep): GuidePart[] =>
  [part, until, ...clear, tab && TABS[tab].part].filter(each => each !== undefined);
/** What is said in place of a step whose part is not seen, being under another tab than the one shown: the way to it. */
function wayToPart({ id, part, tab }: GuideStep, f: GuideFacts): GuideStep | null {
  if (!part || !tab || f.on(part) || !f.on(TABS[tab].part)) return null;
  return { id: `${id}-tab`, part: TABS[tab].part, side: "bottom", when: () => true,
    say: t => t("tree:guide.otherTab", { section: TABS[tab].name(t) }) };
}

/** A step looking at what was made; `of`: which kind of it, where not the first. */
type Look = Omit<GuideStep, "when"> & { part: GuidePart; when?: GuideStep["when"]; of?: RecordKind };
/**
 * One round of a walkthrough: something is asked for, waited for, opened and looked at. `request` is put in the input by
 * the step's button; without it, the person writes it themselves, at the part `ask` names. `makes`: the kinds of thing
 * it makes or changes; the first is what is waited for. Without `open`, what it made is not opened: the next round (or
 * what follows) shows what it does. Without `wait`, the screen itself shows the AI at work, and only a reply that
 * brought nothing is said.
 */
type Beat = {
  request?: (t: TFunction) => string;
  ask: Said;
  wait?: (t: TFunction) => string;
  makes: readonly [RecordKind, ...RecordKind[]];
  /** `run`, where one button gets there. */
  open?: Pick<GuideStep, "part" | "tab" | "side" | "align" | "say"> & { until: GuidePart; run?: (made: GuideRecord) => void };
  looks?: readonly Look[];
};
/**
 * Where a walkthrough's subject stands once it was tried, mostly its tab of the settings: pointed out from `from`, got to
 * by a button (`label`, or "Open") that opens it, and there, at `part`, the last words.
 */
type Place = { from: Said & { part: GuidePart }; label?: (t: TFunction) => string; open: (f: GuideFacts) => void; part: GuidePart } & Pick<GuideStep, "say"> & Partial<Pick<GuideStep, "clear" | "side" | "align">>;
/**
 * A feature's walkthrough, the same shape for every one, started from its page in How to use, which says what it is for:
 * its first request stands in the input to be sent, what came of it is looked at (`beats`), and then where it is set
 * (`place`). Where a round's reply brought nothing, its wait offers to finish there, uncleared, and the person may ask
 * again instead. Where what a round made is gone since (its Task finished, say), the steps looking at it are passed over.
 * It is cleared once the last kind of thing its last round makes was made.
 */
export function tour({ id, offer, screen, practice, beats, place }: {
  id: string;
  offer: GuideOffer;
  screen?: () => void;
  practice?: true;
  beats: readonly [Beat, ...Beat[]];
  place: Place;
}): GuideDefinition {
  const opens = beats[0].request;
  const gone = (of: RecordKind, f: GuideFacts) => !!f.made[of]?.gone;
  /** What the walkthrough was for. */
  const target = beats.at(-1)!.makes.at(-1)!;
  /** What was asked for was answered, and nothing it was to make or change came of it, in one of the first `rounds`. */
  const cameToNothing = (rounds: number) => (f: GuideFacts) =>
    f.sent && f.settled && beats.slice(0, rounds).some(({ makes: [kind] }) => !f.made[kind]);
  /** Its own request is in the input. */
  const asked = (f: GuideFacts) => f.asked === id;
  const finish = (t: TFunction) => t("tree:guide.finishTour");
  const round = ({ request, ask, wait, makes, open, looks = [] }: Beat, at: number): GuideStep[] => {
    const [kind] = makes, name = at ? `${id}-${at + 1}` : id;
    // Finished at a wait, the steps of that round and of those after it are passed over.
    const over = cameToNothing(at), nothing = cameToNothing(at + 1);
    /** What it made is being worked on again (a fix asked for), and is waited for once more. */
    const redoing = (f: GuideFacts) => !!f.made[kind]?.pending;
    /** The input holds what this round sends; not while part of it is still being chosen from a list. */
    const ready = (f: GuideFacts) => request ? asked(f) : f.drafting && !f.on("choosing");
    const said: GuideStep[] = [
      // Its request put in the input (nothing is read or made until it is sent), then sending it.
      { id: `${name}-ask`, part: "input", ...AT_INPUT, align: "end", ...ask, begins: makes, fresh: true, past: over,
        completed: f => ready(f) || f.sent, repeatWhen: f => !ready(f) && !f.sent, when: f => !ready(f) && !f.sent && !f.busy,
        ...request && { action: { label: (t: TFunction) => t("tree:guide.fillRequest"), run: (t: TFunction, f: GuideFacts) => putRequest(t, request, id, !!f.stage.read) } },
        say: (t, f) => withDraftKept(t, ask.say(t, f), !!request && f.theirs || f.aside) },
      { id: `${name}-send`, part: "send", clear: ["words", "overInput", "panel"], side: "right", past: over,
        completed: f => f.sent, repeatWhen: f => ready(f) && !f.sent, when: ready,
        // What the page opened with is said here, not having been said at the input.
        say: (t, f) => withDraftKept(t, !at && opens ? t("tree:guide.tour.sendThis", { words: ask.say(t, f) }) : t("tree:guide.tour.send"), f.aside) },
      { id: `${name}-wait`, anywhere: true, part: "coordinator", clear: ["foot", "overInput"], side: "top", past: over,
        completed: f => !!f.made[kind], repeatWhen: redoing, when: f => f.sent && !f.made[kind] && (!!wait || nothing(f)),
        next: nothing, nextLabel: finish, leave: showHome, say: (t, f) => nothing(f) || !wait ? t("tree:guide.tour.nothing") : wait(t) },
      ...open ? [opening(open)] : [],
      ...looks.map(({ of = kind, when = (f: GuideFacts) => f.on(look.part) || !!look.tab && f.on(TABS[look.tab].part), ...look }): GuideStep => ({ ...look, when: f => !redoing(f) && when(f),
        past: f => nothing(f) || gone(of, f) || !!look.past?.(f) })),
    ];
    return said;
    function opening({ run, ...pointed }: NonNullable<Beat["open"]>): GuideStep {
      return { id: `${name}-open`, ...pointed, past: f => nothing(f) || gone(kind, f), when: f => !!f.made[kind] && !gone(kind, f) && !redoing(f),
        ...run && { action: { label: t => t("tree:guide.open"), run: (_t, f) => { const made = f.made[kind]; if (made) run(made); } } } };
    }
  };
  const { from, label, open, ...last } = place, none = cameToNothing(beats.length);
  const unset = (f: GuideFacts) => f.settled && !f.made[target];
  const steps: readonly GuideStep[] = [
    // A Task the request made may ask back: its question, or its row while the question is not open.
    // A question that came back is the person's to answer before anything more happens; not while what they just sent is
    // still with the coordinator, which is how an answer travels.
    { id: `${id}-asked`, anytime: true, anywhere: true, say: t => t("tree:guide.tour.asked"), part: "askingBox", clear: ["detail", "foot", "overInput"], side: "left", align: "start",
      when: f => !f.busy && f.on("askingBox") },
    { id: `${id}-asking`, anytime: true, say: t => t("tree:guide.tour.asking"), part: "askingRow", tab: "inbox", side: "bottom", align: "start", when: f => !f.busy && !!f.made.question },
    // Work that stopped waits for the person too, and goes on once they have asked for it again.
    { id: `${id}-failed`, anytime: true, say: t => t("tree:guide.tour.failed"), part: "failedRow", tab: "inbox", until: "openFailed", side: "bottom", align: "start", when: f => !f.busy && !!f.made.failed },
    ...beats.flatMap(round),
    // What was to be registered may be missing though its Task came: then there is nothing to open, and it finishes here.
    // Said only beside what it points at: once that is closed, the step that opens it comes round again.
    { id: `${id}-place`, anywhere: true, ...from, past: none, when: f => f.on(from.part) && (!!f.made[target] || f.settled), until: last.part,
      action: { label: label ?? (t => t("tree:guide.open")), run: (_t, f) => { open(f); return f.on(last.part); } },
      next: unset, nextLabel: finish, leave: showHome, say: (t, f) => unset(f) ? t("tree:guide.tour.nothing") : from.say(t, f) },
    { ...atEnd(`${id}-end`, last), past: f => none(f) || unset(f), when: f => f.on(last.part), leave: showHome },
  ];
  return { id, kind: "course", offer, opens, screen, practice: practice && wayToPractice(id), achieved: f => !!f.made[target],
    makes: [...new Set([...beats.flatMap(beat => beat.makes), "question" as const, "failed" as const])], steps };
}

/**
 * The stage as a new round of asking begins on it: what was sent and what there was so far came before, and `makes` is
 * waited for anew. What the input holds now is not the person writing.
 */
export function newRound(stage: Started, makes: readonly RecordKind[] = []): Started {
  const { sent: _sent, known: _known, active: _active, made, ...kept } = stage;
  const left = Object.entries(made ?? {}).filter(([kind]) => !makes.includes(kind as RecordKind));
  return { ...kept, at: Date.now(), intro: true, ...left.length && { made: Object.fromEntries(left) } };
}
type Started = Extract<GuideStage, { stage: "started" }>;
/** A stage whose request has not gone out, back from sending it to asking for it: what the input holds now is not the person writing. */
export function askingAgain({ steps }: GuideDefinition, stage: Started): Started {
  const at = steps.findIndex(step => step.id === stage.cursor), ask = steps[at - 1];
  if (!ask?.fresh) return at < 0 || steps[at]!.fresh ? { ...stage, intro: true } : stage;
  const { active: _, ...rest } = stage;
  return { ...rest, seen: stage.seen.filter(id => id !== ask.id), cursor: ask.id, intro: true };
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
  !!stage && stage.stage !== "done" && !stage.paused && stepsLeft(guide, stage.seen).some(step => step.reads?.includes(read));

export type GuideProgress = { entry: GuideStep | null; again: boolean; next: GuideStage };

/**
 * Nothing is said while what the person sent has not reached the coordinator; the guide goes on meanwhile all the same. Where the
 * practice project is not in view, the way back to it is said instead of what is to be done there; and where the list is
 * on another tab than a step's row, the way to that tab.
 */
export function advanceGuide(guide: GuideDefinition, f: GuideFacts, presented: string | null = null): GuideProgress {
  const progress = headOf(guide, f, presented);
  const instead = (entry: GuideStep | null) => ({ ...progress, entry, again: false });
  if (f.soon) return instead(null);
  if (!guide.practice || !f.away) {
    const way = progress.entry && wayToPart(progress.entry, f);
    return way ? instead(way) : progress;
  }
  // What is written while elsewhere is about the work there.
  const next = progress.next.stage === "started" && !f.sent ? askingAgain(guide, progress.next) : progress.next;
  return { ...(progress.entry && !progress.entry.anywhere ? instead(guide.practice) : progress), next };
}

/** Whether what the guide is for has come of it: it is cleared from its last words on, however they are put away. */
const achieved = (guide: GuideDefinition, f: GuideFacts) => !guide.achieved || guide.achieved(f);

/** Resolve the head before looking at its target. A missing element only hides its balloon. */
function headOf(guide: GuideDefinition, f: GuideFacts, presented: string | null): GuideProgress {
  const { stage } = f;
  if (f.doneHere === undefined) return { entry: null, again: false, next: stage };
  const { steps } = guide;
  // A guide that closes on a Task finished has nothing more to say once that Task is gone: it is asked for again.
  if (hasClose(guide) && f.lost && !f.doneHere)
    return { entry: null, again: false, next: newRound({ stage: "started", at: stage.at, seen: [], ...stage.read && { read: stage.read } }) };
  const interrupting = steps.find(step => step.anytime && step.when(f));
  if (interrupting) return { entry: interrupting.until && f.on(interrupting.until) ? null : interrupting, again: false, next: stage };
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
    // What is on the screen was read for the round before: this one's is read once it is stored as begun.
    if (step.begins && stage.stage === "started" && stage.cursor !== step.id && !step.past?.(f))
      return { entry: null, again: false, next: newRound({ ...stage, seen: [...seen], cursor: step.id }, step.begins) };
    if (completed(step, f)) {
      seen.add(step.id);
      continue;
    }
    if (step.past?.(f)) continue;
    const ready = step.when(f);
    const engaged = (ready && presented === step.id) || stage.active === step.id;
    const next = progressAt(stage, step, engaged ? step.id : undefined, [...seen]);
    if (ready) return { entry: step, again: false, next: step.last && achieved(guide, f) ? { ...next, read: true } : next };
    const prior = reminder(index);
    return { entry: prior, again: !!prior, next };
  }
  // Each step of it read or passed over (a closing one only once a confirmed completion has opened the close).
  if (index === steps.length) return { entry: null, again: false, next: { stage: "done", ...(stage.read || achieved(guide, f)) && { read: true as const } } };
  // Before the close, familiar hints can accompany subsequent turns.
  const next = progressAt(stage, steps[index], undefined, [...seen]);
  const repeat = reminder(index);
  return { entry: repeat, again: !!repeat, next };
}

function progressAt(stage: Exclude<GuideStage, { stage: "done" }>, step: GuideStep | undefined, active: string | undefined, seen: string[]): Exclude<GuideStage, { stage: "done" }> {
  const progress = { seen, cursor: step?.id, active, finished: stage.finished, ...stage.read && { read: stage.read }, ...stage.sent && { sent: stage.sent } };
  if (stage.stage === "turn" || (step?.turn && active !== undefined)) return { stage: "turn", at: stage.at, ...progress };
  return { stage: "started", at: stage.at, ...progress, ...stage.known && { known: stage.known }, ...stage.made && { made: stage.made },
    ...(stage.intro && step?.fresh ? { intro: true as const } : {}) };
}

/** Whether a guide starts by itself on this kind of screen. */
export const startsGuide = (guide: GuideDefinition, stage: GuideStage | null, screen: GuideScreen | null) =>
  stage === null && !!guide.unasked && saidOn(guide, screen);

/** One confirmed completion opens the close. Otherwise every pending read must settle before task steps resume. */
export function finishedHere(states: readonly (string | null | undefined)[]): boolean | undefined {
  if (states.includes("done")) return true;
  return states.includes(undefined) ? undefined : false;
}
