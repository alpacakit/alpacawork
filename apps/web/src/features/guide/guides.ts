import type { TFunction } from "i18next";
import { SNIPPET_MARK } from "@alpacawork/contract";
import { openAnalysis } from "@/features/analysis/open";
import { openAutomation, openAutomationsList } from "@/features/automations/open";
import { useConversationSources } from "@/features/checks/conversation-sources";
import { useConversation } from "@/features/coordinator/coordinator";
import { requestInDraft } from "@/features/coordinator/editor/draft";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import { AT_INPUT, atEnd, reviewTab, tour, wayToPractice, withDraftKept, type GuideDefinition, type GuideFacts } from "./guide-definition";

/**
 * Every guide, each one object. To add one: write it here, its words in the locales, and `data-*` on what it points at
 * (PARTS); only a new kind of thing its request makes needs a reader (records.ts).
 */

/**
 * The person's turn open in the detail, as a question or a report, while nothing they sent is still with the
 * coordinator: what they just sent (an answer in their own words, one more) answers it, so it is not said to be awaiting
 * them until what comes of it is known.
 */
const openTurn = (f: GuideFacts, kind: "question" | "result") => f.open === kind && !f.busy;
/** Agents are on what was asked: not while the coordinator still is, nor where it failed on the way. */
const atWork = (f: GuideFacts) => f.working > 0 && !f.busy && !f.failed;
/** Its question was answered: what the AI is on now is what comes of the answer. */
const answered = (f: GuideFacts) => f.stage.seen.includes("send-answer");
const close = (t: TFunction) => t("reader:nextQuestion.close");

const existingWork = (f: GuideFacts) => f.tasks > 0 && !f.stage.cursor && !(f.stage.stage === "started" && f.stage.intro);
const reportInstead = (f: GuideFacts) => !f.unknownReviews && f.questions === 0 && f.results > 0;

/** Also offered in settings, over the checks. */
export const conversationRequest = (t: TFunction) => t("tree:guide.conversationRequest");
/** The first guide's request, which a new person on a phone can also send from the welcome. */
export const firstRequest = (t: TFunction) => t("tree:guide.example");

/**
 * The first request, from sending it to its result. A new person starts it from the welcome, which on a phone offers its
 * request instead (its steps are said on a computer); anyone, from How to use at any time.
 */
export const FIRST_GUIDE: GuideDefinition = {
  id: "computer",
  kind: "course",
  on: "computer",
  practice: wayToPractice("computer"),
  offer: { level: "first", name: t => t("chrome:course.name.computer"), what: t => t("chrome:course.feature.computer", { section: reviewTab(t) }), minutes: 4, request: firstRequest },
  steps: [
  { id: "send", part: "input", ...AT_INPUT, align: "end", fresh: true,
    completed: f => f.drafting || f.sent, past: existingWork,
    repeatWhen: f => f.stage.stage === "started" && !f.drafting && !f.sent, when: f => !f.drafting && !f.sent,
    action: { label: t => t("tree:guide.tryExample"), run: t => requestInDraft(firstRequest(t), "computer") },
    say: (t, f) => withDraftKept(t, t("tree:guide.say.send"), f.theirs || f.aside) },
  { id: "send-ready", part: "send", clear: ["words", "overInput", "panel"], side: "right", completed: f => f.sent, past: f => existingWork(f) && !f.drafting, repeatWhen: f => f.drafting, when: f => f.drafting,
    say: (t, f) => withDraftKept(t, t("tree:guide.say.sendReady"), f.aside), again: t => t("tree:guide.say.sendReady") },
  { id: "received", part: "coordinator", clear: ["foot", "overInput"], side: "top", align: "start", next: true, past: f => f.questions > 0 || f.results > 0 || f.failed, when: f => f.sent, roles: "sent",
    say: t => t("tree:guide.say.received") },
  // With the Task at work opened, what is said moves into the detail with the person.
  { id: "opened", anytime: true, part: "openWork", side: "bottom", align: "start", when: f => f.sent && atWork(f) && f.open === "working",
    say: (t, f) => t(answered(f) ? "tree:guide.say.openedAgain" : "tree:guide.say.opened") },
  // Said while the AI is at work, in every turn, until something comes back; beside the list, whose Review tab it names.
  { id: "working", part: "working", side: "right", completed: f => f.questions > 0 || f.results > 0, repeatWhen: f => atWork(f) && !f.questions && !f.results && !f.reading, when: atWork,
    roles: "owner", say: t => t("tree:guide.say.working"), again: t => t("tree:guide.again.working", { section: reviewTab(t) }) },
  { id: "question", turn: true, part: "questionRow", tab: "inbox", side: "bottom", repeatWhen: f => f.questions > 0 && f.open !== "question", completed: f => f.open === "question", past: reportInstead, when: f => f.questions > 0,
    say: t => t("tree:guide.say.question"), again: t => t("tree:guide.again.question") },
  { id: "answer", turn: true, part: "asked", clear: ["detail", "foot", "overInput"], side: "left", align: "start", repeatWhen: f => openTurn(f, "question") && !f.drafting, past: reportInstead,
    completed: f => f.drafting, when: f => openTurn(f, "question"),
    say: t => t("tree:guide.say.answer"), again: (t, f) => t(answered(f) ? "tree:guide.again.answer" : "tree:guide.say.answer") },
  { id: "send-answer", turn: true, part: "send", clear: ["words", "overInput", "panel"], side: "right", repeatWhen: f => openTurn(f, "question") && f.drafting, past: reportInstead,
    completed: f => f.busy && !f.drafting && f.open !== "question", when: f => openTurn(f, "question") && f.drafting, roles: "sent",
    say: t => t("tree:guide.say.sendAnswer"), again: t => t("tree:guide.again.sendAnswer") },
  { id: "result", turn: true, part: "resultRow", tab: "inbox", side: "bottom", repeatWhen: f => f.results > 0 && f.open !== "result", completed: f => f.open === "result", when: f => f.results > 0,
    say: (t, f) => t(answered(f) ? "tree:guide.say.result" : "tree:guide.again.result"), again: t => t("tree:guide.again.result") },
  { id: "accept", turn: true, part: "finish", side: "top", align: "end", repeatWhen: f => openTurn(f, "result") && !f.drafting, when: f => openTurn(f, "result") && !f.drafting,
    say: t => t("tree:guide.say.accept"), again: t => t("tree:guide.again.accept") },
  { ...atEnd("end", { say: t => t("tree:guide.say.end", { course: t("chrome:howItWorks.button") }) }), closing: true },
  ],
};

/** The first look on a phone, whatever was done on a computer. */
const PHONE_GUIDE: GuideDefinition = {
  id: "phone",
  kind: "hint",
  on: "phone",
  unasked: true,
  steps: [
  { id: "phone-working", part: "doingFolded", side: "bottom", next: true, nextLabel: close, past: f => f.questions > 0 || f.results > 0, when: f => f.working > 0 && !f.failed && !f.reading,
    say: t => t("tree:guide.say.phoneWorking", { section: reviewTab(t) }) },
  // Said once a choice is made: until then the question is what is read.
  { id: "phone-swipe", part: "send", clear: ["words", "overInput"], side: "top", align: "end", next: true, nextLabel: close, swipe: true,
    past: f => f.open === "result", when: f => f.open === "question" && f.drafting,
    say: t => t("tree:guide.say.phoneQuestion") },
  { id: "phone-accept", part: "finish", side: "top", align: "end", next: true, nextLabel: close, when: f => f.open === "result" && !f.drafting,
    say: t => t("tree:guide.say.phoneResult") },
  { id: "phone-notify", part: "settingsOverList", side: "bottom", align: "end", next: true, nextLabel: close, reads: ["push"],
    past: f => f.pushOff === false, when: f => !!f.pushOff && !f.reading,
    action: { label: t => t("tree:guide.openNotifications"), run: () => openSettings("notifications") },
    say: t => t("tree:guide.say.phoneNotify") },
  ],
};

/** Opening the Task a round made, once its report is in. */
const MADE_REPORT = { part: "madeTask", tab: "inbox", until: "openTask", side: "bottom", align: "start", say: (t: TFunction) => t("tree:guide.tour.taskOpen") } as const;
/** What to see on a report that came, said at Done on it, so what was tried does not pile up. */
const finished = (id: string, sees: (t: TFunction) => string, of: "task" | "delivered" = "task") => ({ id: `${id}-finish`, of, closes: of, part: of === "task" ? "finishMade" : "finishSent", side: "top", align: "end",
  completed: (f: GuideFacts) => !!f.made[of]?.gone, say: (t: TFunction) => t("tree:guide.tour.finish", { words: sees(t) }) }) as const;
const ofFeature = (id: "snippet" | "policy" | "checks" | "model" | "review" | "conversations" | "automation" | "analysis") =>
  ({ name: (t: TFunction) => t(`chrome:course.name.${id}`), what: (t: TFunction) => t(`chrome:course.feature.${id}`, { mark: SNIPPET_MARK, section: reviewTab(t) }) });

const tabName = (t: TFunction, tab: "snippets" | "policy" | "checks" | "models") => t(`panels:settings.tabs.${tab}`);
/** A tab of the settings, told from the project's name, whose menu opens them: what was registered stands there. */
const inSettings = (tab: "snippets" | "policy" | "checks" | "models") => ({
  from: { part: "settings", side: "bottom", align: "start", say: (t: TFunction) => t("tree:guide.tour.place", { tab: tabName(t, tab) }) },
  open: () => openSettings(tab), side: "bottom", align: "start", say: (t: TFunction) => t("tree:guide.tour.placeEnd"),
}) as const;
const snippetRequest = (t: TFunction) => t("tree:guide.snippetRequest", { name: t("tree:guide.snippetName"), request: t("tree:guide.snippetText") });

/** The features' walkthroughs, in the order they are offered in. */
const FEATURE_GUIDES: readonly GuideDefinition[] = [
  // One is registered, then chosen in the input, where its words are left for the person to go on with: nothing is made.
  tour({
    id: "snippet",
    offer: { level: "rules", ...ofFeature("snippet"), minutes: 1 },
    beats: [{ request: snippetRequest, ask: { say: t => t("tree:guide.tour.snippetAsk", { name: t("tree:guide.snippetName") }) }, makes: ["snippet"],
      looks: [{ id: "snippet-use", part: "snippetMark", side: "right", align: "start", completed: f => f.drafting && !f.on("choosing"),
        say: t => t("tree:guide.tour.snippetUse", { mark: SNIPPET_MARK, name: t("tree:guide.snippetName") }) }] }],
    place: { ...inSettings("snippets"), part: "madeSnippet",
      from: { ...AT_INPUT, align: "end", part: "input", say: t => t("tree:guide.tour.snippetFilled", { tab: tabName(t, "snippets") }) } },
  }),
  tour({
    id: "policy", practice: true,
    offer: { level: "rules", ...ofFeature("policy"), minutes: 2 },
    beats: [{ request: t => t("tree:guide.policyRequest"), ask: { say: t => t("tree:guide.tour.policyAsk") }, wait: t => t("tree:guide.tour.taskWait"),
      makes: ["task", "policy"], open: MADE_REPORT, looks: [finished("policy", t => t("tree:guide.tour.policySees"))] }],
    place: { ...inSettings("policy"), part: "madePolicy" },
  }),
  tour({
    id: "checks", practice: true,
    offer: { level: "rules", ...ofFeature("checks"), minutes: 3 },
    beats: [{ request: t => t("tree:guide.checksRequest"), ask: { say: t => t("tree:guide.tour.checksAsk") }, wait: t => t("tree:guide.tour.taskWait"),
      makes: ["task", "check"], open: MADE_REPORT,
      looks: [
        { id: "checks-list", part: "checkList", clear: ["foot", "overInput"], side: "left", next: true,
          when: f => f.on("openTask") && f.on("checkList"), say: t => t("tree:guide.tour.checksList") },
        finished("checks", t => t("tree:guide.tour.checksSees")),
      ] }],
    place: { ...inSettings("checks"), part: "checkCatalog" },
  }),
  tour({
    id: "model", practice: true,
    offer: { level: "rules", ...ofFeature("model"), minutes: 1 },
    beats: [{ request: t => t("tree:guide.modelRequest"), ask: { say: t => t("tree:guide.tour.modelAsk") }, makes: ["order"] }],
    place: { ...inSettings("models"), part: "madeOrder", align: "end", say: t => t("tree:guide.tour.modelEnd"),
      open: ({ made: { order } }) => { if (order?.project) useDialogStore.getState().openProject(order.project, "models"); else openSettings("models"); } },
  }),
  tour({
    id: "review", practice: true,
    offer: { level: "rules", ...ofFeature("review"), minutes: 5,
      tips: [{ label: t => t("chrome:howItWorks.twoModels"), request: t => t("tree:guide.twoModelsRequest") }] },
    beats: [{ request: t => t("tree:guide.reviewRequest"), ask: { say: t => t("tree:guide.tour.reviewAsk") }, wait: t => t("tree:guide.tour.reviewWait"),
      makes: ["task", "policy"], open: MADE_REPORT, looks: [finished("review", t => t("tree:guide.tour.reviewSees"))] }],
    place: { ...inSettings("policy"), part: "madePolicy" },
  }),
  // Its subject is what the person really said, so it asks where they are, not in the practice project.
  tour({
    id: "conversations",
    offer: { level: "rules", ...ofFeature("conversations"), minutes: 7, useShown: useConversationSources },
    beats: [{ request: conversationRequest, ask: { say: t => t("tree:guide.tour.conversationsAsk") }, wait: t => t("tree:guide.tour.conversationsWait"), makes: ["task"], open: MADE_REPORT,
      looks: [finished("conversations", t => t("tree:guide.tour.conversationsSees"))] }],
    place: { ...inSettings("checks"), part: "checkCatalog" },
  }),
  tour({
    id: "automation", practice: true,
    offer: { level: "hands-off", ...ofFeature("automation"), minutes: 3,
      tips: [{ label: t => t("chrome:howItWorks.failures"), request: t => t("tree:guide.failuresRequest") },
        { label: t => t("chrome:howItWorks.handOn"), request: t => t("tree:guide.handOnRequest") }] },
    screen: openAutomationsList,
    beats: [{
      request: t => t("tree:guide.dailyRequest"), ask: { say: t => t("tree:guide.tour.automationAsk") }, makes: ["automation", "delivered"],
      open: { part: "madeAutomation", tab: "automations", until: "automationWindow", side: "bottom", align: "start", say: t => t("tree:guide.tour.automationOpen"),
        run: made => openAutomation(made.id, { pane: "about" }) },
      looks: [
        // Tried once, it makes its Task now, as it would each morning.
        { id: "automation-try", part: "tryOut", completed: f => !!f.made.delivered, side: "bottom", align: "end", say: t => t("tree:guide.tour.automationTry") },
        { id: "automation-working", of: "delivered", part: "sentRow", side: "bottom", align: "start", completed: f => !!f.made.delivered && !f.made.delivered.working,
          say: t => t("tree:guide.tour.automationWorking") },
        { id: "automation-sent", of: "delivered", part: "sentRow", tab: "inbox", until: "openSent", side: "bottom", align: "start", when: f => !!f.made.delivered && !f.made.delivered.working,
          action: { label: t => t("tree:guide.open"), run: (_t, f) => { if (f.made.delivered) useViewStore.getState().openReader(f.made.delivered.id); } },
          say: t => t("tree:guide.tour.taskOpen") },
        finished("automation", t => t("tree:guide.tour.automationSees"), "delivered"),
      ],
    }],
    place: { from: { part: "automations", side: "bottom", align: "start", say: t => t("tree:guide.tour.automationPlace") },
      open: ({ made }) => { if (made.automation) openAutomation(made.automation.id, { pane: "about" }); },
      part: "flow", side: "left", align: "start", say: t => t("tree:guide.tour.automationEnd") },
  }),
  // The AI reads the same records and settings the screen shows, and proposes.
  tour({
    id: "analysis",
    offer: { level: "hands-off", ...ofFeature("analysis"), minutes: 2,
      tips: [{ label: t => t("chrome:howItWorks.weekly"), request: t => t("tree:guide.weeklyRequest") },
        { label: t => t("chrome:howItWorks.conflicts"), request: t => t("tree:guide.conflictsRequest") },
        { label: t => t("chrome:howItWorks.upkeep"), request: t => t("tree:guide.upkeepRequest") }] },
    beats: [{
      request: t => t("tree:guide.analysisRequest"), ask: { say: t => t("tree:guide.tour.analysisAsk") }, makes: ["reply"],
      open: { part: "coordinator", until: "panel", side: "top", say: t => t("tree:guide.tour.analysisOpen"),
        run: () => useConversation.getState().setExpanded(true) },
    }],
    place: { from: { part: "panel", side: "right", align: "start", say: t => t("tree:guide.tour.analysisProposal") },
      label: t => t("tree:guide.openAnalysis"), open: () => { useConversation.getState().setExpanded(false); openAnalysis(); },
      part: "figures", side: "left", align: "start", say: t => t("tree:guide.tour.analysisEnd") },
  }),
];

/** Every guide there is, the offered ones in the order they are offered. */
export const GUIDES: readonly GuideDefinition[] = [FIRST_GUIDE, ...FEATURE_GUIDES, PHONE_GUIDE];
