import type { TFunction } from "i18next";
import { openAnalysis } from "@/features/analysis/open";
import { openAutomation, openAutomationsList } from "@/features/automations/open";
import { useConversationSources } from "@/features/checks/conversation-sources";
import { useConversation } from "@/features/coordinator/coordinator";
import { exampleInDraft, requestInDraft } from "@/features/coordinator/editor/draft";
import { openSettings } from "@/state/dialog-store";
import { AT_INPUT, askOnHome, tour, withDraftKept, type GuideDefinition, type GuideFacts, type StoryCard } from "./guide-definition";

/**
 * Every guide, each one object. To add one: write it here, its words in the locales, and `data-*` on what it points at
 * (PARTS); only a new kind of thing its request makes needs a reader (records.ts).
 */

const turnSection = (t: TFunction) => t("tree:home.turn");
/**
 * The person's turn open in the detail, as a question or a report, while nothing they sent is still with the
 * coordinator: what they just sent (an answer in their own words, one more) answers it, so it is not said to be awaiting
 * them until what comes of it is known.
 */
const openTurn = (f: GuideFacts, kind: "question" | "result") => f.open === kind && !f.busy;
const finish = (t: TFunction) => t("ui:coordinatorCard.done");
/** Over the input while a Task is read beside it: the row with Done stays seen, and a balloon too wide to stay off the
 *  detail reaches over that instead. */
const OVER_ROW = { clear: ["foot", "overInput", "panel"], side: "top", align: "start" } as const;
/** What a swipe of the open card does, in the screen's own words: Done, and the hold swipe's. */
const swipeWords = (t: TFunction) => ({ finish: finish(t), hold: t("reader:swipe.hold") });

const existingWork = (f: GuideFacts) => f.tasks > 0 && !f.stage.cursor && !(f.stage.stage === "started" && f.stage.intro);
const hasRow = (f: GuideFacts) => f.working + f.questions + f.results > 0;
/** The only rows there are stand under In progress, folded as the list first holds it. */
const rowsFolded = (f: GuideFacts) => f.on("doingFolded") && !f.on("workingRow");
const reportInstead = (f: GuideFacts) => !f.unknownReviews && f.questions === 0 && f.results > 0;

/** The requests the features' empty screens show and put in the input. */
export const automationRequest = (t: TFunction) => t("tree:guide.automationRequest");
export const conversationRequest = (t: TFunction) => t("tree:guide.conversationRequest");

/**
 * The first request, from sending it to its result. A new person's first look: on the welcome, with no Task in the whole
 * workspace (not someone with work elsewhere opening an empty project); begun on a phone, it goes on on a computer, and
 * the welcome says so.
 */
export const FIRST_GUIDE: GuideDefinition = {
  id: "computer",
  kind: "course",
  on: "computer",
  starts: at => at.welcome && at.tasks === 0,
  offer: { trouble: t => t("chrome:howItWorks.request"), gain: t => t("chrome:howItWorks.requestLead"), minutes: 5 },
  steps: [
  { id: "send", part: "input", ...AT_INPUT, align: "end", fresh: true,
    completed: f => f.drafting || f.sent, past: existingWork,
    repeatWhen: f => f.stage.stage === "started" && !f.drafting && !f.sent, when: f => !f.drafting && !f.sent,
    action: { label: t => t("tree:guide.tryExample"), run: t => requestInDraft(t("tree:guide.example"), "computer") },
    say: (t, f) => withDraftKept(t, t("tree:guide.say.send"), f.theirs || f.aside) },
  { id: "send-ready", part: "send", clear: ["words", "overInput", "panel"], side: "right", completed: f => f.sent, past: f => existingWork(f) && !f.drafting, repeatWhen: f => f.drafting, when: f => f.drafting,
    say: (t, f) => withDraftKept(t, t("tree:guide.say.sendReady"), f.aside), again: t => t("tree:guide.say.sendReady") },
  { id: "received", part: "coordinator", clear: ["foot", "overInput"], side: "top", next: true, past: f => hasRow(f) && !f.sent && !f.talked && !f.busy, repeatWhen: f => f.busy, when: f => f.sent || f.busy || f.talked, roles: "sent",
    say: t => t("tree:guide.say.received"), again: t => t("tree:guide.again.received") },
  { id: "unfold", part: "doingFolded", side: "bottom", until: "workingRow", past: f => f.reading || f.questions > 0 || f.results > 0,
    when: f => f.on("doingFolded"), say: t => t("tree:guide.say.unfold") },
  { id: "working", part: "workingRow", side: "bottom", next: true, repeatWhen: f => f.working > 0 && !rowsFolded(f) && !f.busy && !f.questions && !f.results, when: f => hasRow(f) && !rowsFolded(f), roles: "owner",
    say: t => t("tree:guide.say.working", { section: turnSection(t) }), again: t => t("tree:guide.again.working", { section: turnSection(t) }) },
  { id: "open-row", part: "workingRow", side: "bottom", completed: f => f.reading, repeatWhen: f => f.stage.stage === "started" && hasRow(f) && !rowsFolded(f) && !f.reading && !f.busy, when: f => hasRow(f) && !rowsFolded(f),
    say: t => t("tree:guide.say.openRow") },
  { id: "detail", part: "detail", clear: ["foot", "overInput"], side: "left", next: true, when: f => f.reading,
    say: t => t("tree:guide.say.detail") },
  { id: "stop", part: "taskState", side: "top", align: "end", next: true,
    past: f => f.stage.stage === "turn" || f.questions > 0 || f.results > 0, when: f => f.open === "working",
    say: t => t("tree:guide.say.stop", { stop: t("ui:state.stopped") }) },
  { id: "question", turn: true, part: "questionRow", side: "bottom", repeatWhen: f => f.questions > 0 && f.open !== "question", completed: f => f.open === "question", past: reportInstead, when: f => f.questions > 0,
    say: t => t("tree:guide.say.question"), again: t => t("tree:guide.again.question") },
  { id: "answer", turn: true, part: "asked", clear: ["detail", "foot", "overInput"], side: "left", align: "start", repeatWhen: f => openTurn(f, "question") && !f.drafting, past: reportInstead, goal: f => f.drafting, when: f => openTurn(f, "question"),
    say: t => t("tree:guide.say.answer"), again: t => t("tree:guide.again.answer") },
  { id: "send-answer", turn: true, part: "send", clear: ["words", "overInput", "panel"], side: "right",
    repeatWhen: f => openTurn(f, "question") && f.drafting, past: reportInstead, completed: f => f.busy && !f.drafting && f.open !== "question", when: f => openTurn(f, "question") && f.drafting, roles: "sent",
    say: t => t("tree:guide.say.sendAnswer"), again: t => t("tree:guide.again.sendAnswer") },
  { id: "result", turn: true, part: "resultRow", side: "bottom", repeatWhen: f => f.results > 0 && f.open !== "result", completed: f => f.open === "result", when: f => f.results > 0,
    say: t => t("tree:guide.say.result"), again: t => t("tree:guide.again.result") },
  { id: "more", turn: true, part: "input", ...OVER_ROW,
    goal: f => f.drafting, when: f => openTurn(f, "result"),
    action: { label: t => t("tree:guide.tryExample"), run: t => exampleInDraft(t("tree:guide.moreExample")) },
    say: t => t("tree:guide.say.more") },
  { id: "label", turn: true, part: "label", ...OVER_ROW,
    past: f => f.open === "result" && !f.labelled || f.busy && !f.drafting, when: f => f.open === "result" && f.drafting && f.labelled,
    say: t => t("tree:guide.say.label") },
  { id: "accept", turn: true, part: "finish", side: "top", align: "end", repeatWhen: f => openTurn(f, "result") && !f.drafting, when: f => openTurn(f, "result") && !f.drafting,
    say: t => t("tree:guide.say.accept"), again: t => t("tree:guide.again.accept") },
  { id: "phone", closing: true, part: "settings", side: "bottom", align: "end", next: true, picture: () => "send",
    action: { label: t => t("tree:guide.openSteps"), run: () => openSettings("apps") },
    past: f => !f.apps, when: f => f.apps,
    say: t => t("tree:guide.say.phone", { settings: t("chrome:appBar.settings"), apps: t("panels:settings.tabs.apps") }) },
  ],
};

/** The first look on a phone, whatever was done on a computer. */
const PHONE_GUIDE: GuideDefinition = {
  id: "phone",
  kind: "hint",
  on: "phone",
  starts: at => at.screen === "phone",
  steps: [
  // Under the grip, past the sheet's head: its close button stays seen.
  { id: "phone-grip", part: "grip", side: "bottom", clear: ["sheetClose"], next: true,
    when: f => f.open === "question" || f.open === "result",
    say: t => t("tree:guide.say.phoneGrip") },
  { id: "phone-swipe", part: "taskButtons", clear: ["foot", "coordinator", "asked"], side: "top", align: "end", next: true,
    picture: f => f.open === "question" ? "send" : "done", when: f => f.open === "question" || f.open === "result",
    say: (t, f) => t(f.open === "question" ? "tree:guide.say.phoneQuestion" : "tree:guide.say.phoneResult", swipeWords(t)) },
  { id: "phone-notify", part: "settingsOverList", side: "bottom", align: "end", next: true, reads: ["push"],
    past: f => f.pushOff === false, when: f => !!f.pushOff && !f.reading,
    action: { label: t => t("tree:guide.openNotifications"), run: () => openSettings("notifications") },
    say: t => t("tree:guide.say.phoneNotify") },
  ],
};

/** Words quoted and repeated on a story's three cards. */
const thrice = (card: StoryCard): readonly StoryCard[] => [card, card, card];

/** The features' walkthroughs, in the order work goes in, which is the order they are offered in. */
const FEATURE_GUIDES: readonly GuideDefinition[] = [
  tour({
    id: "policy",
    offer: { trouble: t => t("chrome:howItWorks.policy"), gain: t => t("chrome:howItWorks.policyLead"), minutes: 2 },
    request: t => t("tree:guide.policyRequest"),
    story: t => ({ now: thrice({ title: t("tree:guide.story.request"), note: t("tree:guide.story.answerFirstAsked") }),
      rule: { title: t("tree:guide.story.policy"), note: t("tree:guide.story.answerFirst") }, then: thrice({ title: t("tree:guide.story.request") }) }),
    intro: t => t("tree:guide.tour.policyIntro"),
    ask: t => t("tree:guide.tour.policyAsk"),
    wait: t => t("tree:guide.tour.policyWait"),
    makes: ["policy"],
    open: { part: "settings", until: "madePolicy", side: "bottom", align: "start", say: t => t("tree:guide.tour.policyOpen"), run: made => openSettings("policy", { project: made.id }) },
    looks: [{ id: "policy-saved", part: "madePolicy", side: "left", align: "start", next: true, say: t => t("tree:guide.tour.policySaved") }],
    end: { say: t => t("tree:guide.tour.policyEnd") },
  }),
  tour({
    id: "checks",
    offer: { trouble: t => t("chrome:howItWorks.checks"), gain: t => t("chrome:howItWorks.checksLead"), minutes: 3,
      // Checks can also be found in the person's past conversations, where this PC has any.
      also: { useShown: useConversationSources, label: t => t("panels:settings.checks.fromConversations"), request: conversationRequest } },
    request: t => t("tree:guide.checksRequest"),
    story: t => ({ now: thrice({ title: t("tree:guide.story.result"), note: t("tree:guide.story.shortenAsked") }),
      rule: { title: t("tree:guide.story.check"), note: t("tree:guide.story.shortEnough") }, then: thrice({ title: t("tree:guide.story.checked") }) }),
    intro: t => t("tree:guide.tour.checksIntro"),
    ask: t => t("tree:guide.tour.checksAsk"),
    wait: t => t("tree:guide.tour.checksWait"),
    makes: ["task", "check"],
    open: { part: "madeTask", until: "openTask", side: "bottom", align: "start", say: t => t("tree:guide.tour.checksOpen") },
    looks: [
      { id: "checks-list", part: "checkList", until: "evidence", clear: ["foot", "overInput"], side: "left",
        when: f => f.on("openTask") && f.on("checkList"), say: t => t("tree:guide.tour.checksList") },
      { id: "checks-evidence", part: "evidence", side: "left", align: "start", next: true, say: t => t("tree:guide.tour.checksEvidence") },
      // The check registered for next time, in settings; passed over where the reply registered none.
      { id: "checks-register", of: "check", part: "settings", until: "madeCheck", side: "bottom", align: "start", past: f => f.made.check === null,
        when: f => !!f.made.check,
        action: { label: t => t("tree:guide.open"), run: (_t, { made: { check } }) => { if (check?.project) openSettings("checks", { project: check.project, check: check.id }); } },
        say: t => t("tree:guide.tour.checksRegister") },
      { id: "checks-registered", of: "check", part: "madeCheck", side: "bottom", align: "start", next: true, past: f => f.made.check === null,
        say: t => t("tree:guide.tour.checksRegistered") },
    ],
    end: { say: (t, f) => {
      const words = t(f.made.check === null ? "tree:guide.tour.checksEndNone" : "tree:guide.tour.checksEnd");
      // What the request wrote still awaits review: it can be finished.
      const { task } = f.made;
      return task && !task.gone && !task.pending ? t("tree:guide.tour.checksEndLeft", { words, section: turnSection(t) }) : words;
    } },
  }),
  tour({
    id: "model",
    offer: { trouble: t => t("chrome:howItWorks.model"), gain: t => t("chrome:howItWorks.modelLead"), minutes: 2 },
    request: t => t("tree:guide.modelRequest"),
    story: t => {
      const works = [t("tree:guide.story.research"), t("tree:guide.story.copy"), t("tree:guide.story.design")] as const;
      const strong = t("tree:guide.story.strong"), fast = t("tree:guide.story.fast");
      return { now: works.map(title => ({ title, note: strong })), then: works.map((title, at) => ({ title, note: at < 2 ? fast : strong })) };
    },
    intro: t => t("tree:guide.tour.modelIntro"),
    ask: t => t("tree:guide.tour.modelAsk"),
    wait: t => t("tree:guide.tour.modelWait"),
    makes: ["order"],
    open: { part: "settings", until: "madeOrder", side: "bottom", align: "start", say: t => t("tree:guide.tour.modelOpen"), run: () => openSettings("models") },
    looks: [{ id: "model-set", part: "madeOrder", side: "bottom", align: "end", next: true, say: t => t("tree:guide.tour.modelSet") }],
    end: { say: t => t("tree:guide.tour.modelEnd") },
  }),
  tour({
    id: "automation",
    offer: { trouble: t => t("chrome:howItWorks.automation"), gain: t => t("chrome:howItWorks.automationLead"), minutes: 3 },
    screen: openAutomationsList,
    request: automationRequest,
    story: t => ({ now: thrice({ title: t("tree:guide.story.morning"), note: t("tree:guide.story.sumUpAsked") }),
      rule: { title: t("tree:guide.story.automation"), note: t("tree:guide.story.daily") }, then: thrice({ title: t("tree:guide.story.summary") }) }),
    intro: t => t("tree:guide.tour.automationIntro"),
    ask: t => t("tree:guide.tour.automationAsk"),
    wait: t => t("tree:guide.tour.automationWait"),
    makes: ["automation"],
    open: { part: "madeAutomation", until: "automationWindow", side: "bottom", align: "start", say: t => t("tree:guide.tour.automationOpen"),
      run: made => openAutomation(made.id, { pane: "about" }) },
    looks: [
      { id: "automation-about", part: "flow", side: "left", align: "start", next: true, say: t => t("tree:guide.tour.automationAbout") },
      // Turning it on is answered where it was done; the step is put away by its own button.
      { id: "automation-on", part: "turnOn", side: "bottom", align: "start", next: true,
        say: (t, f) => t(f.made.automation?.enabled ? "tree:guide.tour.automationTurnedOn" : "tree:guide.tour.automationOn") },
    ],
    end: { say: (t, f) => f.made.automation?.enabled
      ? t("tree:guide.tour.automationEnd", { view: t("ui:inbox.view.automations") }) : t("tree:guide.tour.automationEndOff") },
  }),
  // The AI reads the same records and settings the screen shows, and proposes; what worked becomes an automation.
  tour({
    id: "analysis",
    offer: { trouble: t => t("chrome:howItWorks.analysis"), gain: t => t("chrome:howItWorks.analysisLead"), minutes: 3 },
    request: t => t("tree:guide.analysisRequest"),
    story: t => ({ flow: [t("tree:guide.story.records"), t("tree:guide.story.proposal"), t("tree:guide.story.attempt"), t("tree:guide.story.automation")] }),
    intro: t => t("tree:guide.tour.analysisIntro"),
    ask: t => t("tree:guide.tour.analysisAsk"),
    wait: t => t("tree:guide.tour.analysisWait"),
    makes: ["reply"],
    open: { part: "coordinator", until: "panel", side: "top", say: t => t("tree:guide.tour.analysisOpen"),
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
];

/** Every guide there is, the offered ones in the order they are offered. */
export const GUIDES: readonly GuideDefinition[] = [FIRST_GUIDE, ...FEATURE_GUIDES, PHONE_GUIDE];
