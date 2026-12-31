import type { TFunction } from "i18next";
import { SNIPPET_MARK } from "@alpacawork/contract";
import { openAnalysis } from "@/features/analysis/open";
import { openAutomation, openAutomationsList } from "@/features/automations/open";
import { useConversationSources } from "@/features/checks/conversation-sources";
import { useConversation } from "@/features/coordinator/coordinator";
import { requestInDraft } from "@/features/coordinator/editor/draft";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { useViewStore } from "@/state/view-store";
import { AT_INPUT, tour, wayToPractice, withDraftKept, type GuideDefinition, type GuideFacts, type GuideStory, type StoryLine } from "./guide-definition";

/**
 * Every guide, each one object. To add one: write it here, its words in the locales, and `data-*` on what it points at
 * (PARTS); only a new kind of thing its request makes needs a reader (records.ts).
 */

/** Where questions and results arrive, by the name of the tab a person looks for it on (ListModeBar). */
export const reviewTab = (t: TFunction) => t("ui:inbox.reviewHeading");
/**
 * The person's turn open in the detail, as a question or a report, while nothing they sent is still with the
 * coordinator: what they just sent (an answer in their own words, one more) answers it, so it is not said to be awaiting
 * them until what comes of it is known.
 */
const openTurn = (f: GuideFacts, kind: "question" | "result") => f.open === kind && !f.busy;
const close = (t: TFunction) => t("reader:nextQuestion.close");

const existingWork = (f: GuideFacts) => f.tasks > 0 && !f.stage.cursor && !(f.stage.stage === "started" && f.stage.intro);
const hasRow = (f: GuideFacts) => f.working + f.questions + f.results > 0;
/** The only rows there are stand under In progress, folded as the list first holds it. */
const rowsFolded = (f: GuideFacts) => f.on("doingFolded") && !f.on("workingRow");
const reportInstead = (f: GuideFacts) => !f.unknownReviews && f.questions === 0 && f.results > 0;

/** What is done in a guide, one line of its text for each step. */
const does = (id: string) => (t: TFunction) => t(`chrome:course.does.${id}`).split("\n");

/** Also offered in settings, over the checks. */
export const conversationRequest = (t: TFunction) => t("tree:guide.conversationRequest");
/** The first guide's request, which a new person on a phone can also send from the welcome. */
export const firstRequest = (t: TFunction) => t("tree:guide.example");

/**
 * The first request, from sending it to its result. A new person's first look: on the welcome, with no Task in the whole
 * workspace (not someone with work elsewhere opening an empty project); begun on a phone, it goes on on a computer, and
 * the welcome offers its request there. Begun from How to use at any time later, so it too keeps to the practice project.
 */
export const FIRST_GUIDE: GuideDefinition = {
  id: "computer",
  kind: "course",
  on: "computer",
  practice: wayToPractice("computer"),
  starts: at => at.welcome && at.tasks === 0,
  offer: { level: "first", name: t => t("chrome:course.name.computer"), does: does("computer"), trouble: t => t("chrome:howItWorks.request"), gain: t => t("chrome:howItWorks.requestLead"),
    cleared: t => t("chrome:howItWorks.requestCleared", { section: reviewTab(t) }), minutes: 4, request: firstRequest },
  steps: [
  { id: "send", part: "input", ...AT_INPUT, align: "end", fresh: true,
    completed: f => f.drafting || f.sent, past: existingWork,
    repeatWhen: f => f.stage.stage === "started" && !f.drafting && !f.sent, when: f => !f.drafting && !f.sent,
    action: { label: t => t("tree:guide.tryExample"), run: t => requestInDraft(firstRequest(t), "computer") },
    say: (t, f) => withDraftKept(t, t("tree:guide.say.send"), f.theirs || f.aside) },
  { id: "send-ready", part: "send", clear: ["words", "overInput", "panel"], side: "right", completed: f => f.sent, past: f => existingWork(f) && !f.drafting, repeatWhen: f => f.drafting, when: f => f.drafting,
    say: (t, f) => withDraftKept(t, t("tree:guide.say.sendReady"), f.aside), again: t => t("tree:guide.say.sendReady") },
  { id: "unfold", part: "doingFolded", side: "bottom", until: "workingRow", past: f => f.reading || f.questions > 0 || f.results > 0,
    when: f => f.on("doingFolded"), say: t => t("tree:guide.say.unfold") },
  { id: "open-row", part: "workingRow", side: "bottom", completed: f => f.reading, repeatWhen: f => f.stage.stage === "started" && hasRow(f) && !rowsFolded(f) && !f.reading && !f.busy, when: f => hasRow(f) && !rowsFolded(f),
    say: t => t("tree:guide.say.openRow") },
  // Said while the AI is at work, in every turn, until something comes back.
  { id: "working", part: "workingRow", side: "bottom", completed: f => f.questions > 0 || f.results > 0, repeatWhen: f => f.working > 0 && !rowsFolded(f) && !f.busy && !f.questions && !f.results, when: f => f.working > 0 && !rowsFolded(f) && !f.busy,
    say: t => t("tree:guide.say.working", { section: reviewTab(t) }) },
  { id: "question", turn: true, part: "questionRow", side: "bottom", repeatWhen: f => f.questions > 0 && f.open !== "question", completed: f => f.open === "question", past: reportInstead, when: f => f.questions > 0,
    say: t => t("tree:guide.say.question"), again: t => t("tree:guide.again.question") },
  { id: "answer", turn: true, part: "asked", clear: ["detail", "foot", "overInput"], side: "left", align: "start", repeatWhen: f => openTurn(f, "question") && !f.drafting, past: reportInstead, goal: f => f.drafting, when: f => openTurn(f, "question"),
    say: t => t("tree:guide.say.answer"), again: t => t("tree:guide.again.answer") },
  { id: "send-answer", turn: true, part: "send", clear: ["words", "overInput", "panel"], side: "right",
    repeatWhen: f => openTurn(f, "question") && f.drafting, past: reportInstead, completed: f => f.busy && !f.drafting && f.open !== "question", when: f => openTurn(f, "question") && f.drafting,
    say: t => t("tree:guide.say.sendAnswer"), again: t => t("tree:guide.again.sendAnswer") },
  { id: "result", turn: true, part: "resultRow", side: "bottom", repeatWhen: f => f.results > 0 && f.open !== "result", completed: f => f.open === "result", when: f => f.results > 0,
    say: t => t("tree:guide.say.result"), again: t => t("tree:guide.again.result") },
  { id: "accept", turn: true, part: "finish", side: "top", align: "end", repeatWhen: f => openTurn(f, "result") && !f.drafting, when: f => openTurn(f, "result") && !f.drafting,
    say: t => t("tree:guide.say.accept"), again: t => t("tree:guide.again.accept") },
  { id: "end", closing: true, last: true, anywhere: true, part: "input", ...AT_INPUT, align: "end", when: () => true, say: t => t("tree:guide.say.end") },
  ],
};

/** The first look on a phone, whatever was done on a computer. */
const PHONE_GUIDE: GuideDefinition = {
  id: "phone",
  kind: "hint",
  on: "phone",
  starts: at => at.screen === "phone",
  steps: [
  { id: "phone-working", part: "doingFolded", side: "bottom", next: true, nextLabel: close, past: f => f.questions > 0 || f.results > 0, when: f => f.working > 0 && !f.reading,
    say: t => t("tree:guide.say.working", { section: reviewTab(t) }) },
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

/** The lines of a story's example (GuideStory): the person's, an AI's, and what something set once does. */
const you = (t: TFunction, says: string, name = t("reader:reportFeed.row.tag.you")): StoryLine => ({ by: "you", name, says });
const ai = (t: TFunction, says: string, name = t("tree:guide.story.ai")): StoryLine => ({ by: "ai", name, says });
const set = (name: string, says: string): StoryLine => ({ by: "set", name, says });
/** What the check made of a finding does from then on. */
const checked = (t: TFunction) => set(t("tree:guide.story.check"), t("tree:guide.story.dated"));

/** Opening the Task a round made, once its report is in. */
const MADE_REPORT = { part: "madeTask", until: "openTask", side: "bottom", align: "start", say: (t: TFunction) => t("tree:guide.tour.taskOpen") } as const;
/** Done on a report once it was looked at, so what was tried does not pile up. */
const finished = (id: string, of: "task" | "delivered" = "task") => ({ id: `${id}-finish`, of, closes: of, part: of === "task" ? "finishMade" : "finishSent", side: "top", align: "end",
  completed: (f: GuideFacts) => !!f.made[of]?.gone, say: (t: TFunction) => t("tree:guide.tour.finish") }) as const;
/** What a report that came shows, then Done on it. */
const reported = (id: string, say: (t: TFunction) => string) =>
  [{ id: `${id}-report`, part: "report", side: "left", align: "start", next: true, say }, finished(id)] as const;
/** Work every walkthrough can ask for: it reads the practice project and shows what it made as a page. */
const status = (t: TFunction) => t("tree:guide.statusRequest");

/** The features' walkthroughs, in the order they are offered in: each leans on the one before it. */
const FEATURE_GUIDES: readonly GuideDefinition[] = [
  tour({
    id: "snippet", practice: true,
    offer: { level: "rules", name: t => t("chrome:course.name.snippet"), does: does("snippet"),
      story: t => {
        const words = t("tree:guide.story.statusWords"), done = ai(t, t("tree:guide.story.summed"));
        return { now: [you(t, words), done], then: [you(t, t("tree:guide.story.snippetCall", { mark: SNIPPET_MARK })), set(t("tree:guide.story.snippet"), words), done] };
      },
      trouble: t => t("chrome:howItWorks.snippet"), gain: t => t("chrome:howItWorks.snippetLead", { mark: SNIPPET_MARK }),
      cleared: t => t("chrome:howItWorks.snippetCleared", { mark: SNIPPET_MARK }), minutes: 3 },
    beats: [
      { request: t => t("tree:guide.snippetRequest", { request: status(t) }), ask: { say: t => t("tree:guide.tour.snippetAsk") },
        wait: t => t("tree:guide.tour.snippetWait"), makes: ["snippet"] },
      { ask: { part: "snippetMark", align: "start", say: t => t("tree:guide.tour.snippetUse", { mark: SNIPPET_MARK }) },
        wait: t => t("tree:guide.tour.taskWait"), makes: ["task"], open: MADE_REPORT,
        looks: reported("snippet", t => t("tree:guide.tour.snippetReport", { mark: SNIPPET_MARK })) },
    ],
    end: { say: t => t("tree:guide.tour.snippetEnd") },
  }),
  tour({
    id: "policy", practice: true,
    offer: { level: "rules", name: t => t("chrome:course.name.policy"), does: does("policy"),
      story: t => {
        const counted = ai(t, t("tree:guide.story.counted"));
        return { now: [you(t, t("tree:guide.story.listCounted")), counted], then: [you(t, t("tree:guide.story.list")), set(t("tree:guide.story.policy"), t("tree:guide.story.countFirst")), counted] };
      },
      trouble: t => t("chrome:howItWorks.policy"), gain: t => t("chrome:howItWorks.policyLead"),
      cleared: t => t("chrome:howItWorks.policyCleared"), minutes: 3 },
    beats: [
      { request: t => t("tree:guide.policyRequest"), ask: { say: t => t("tree:guide.tour.policyAsk") }, wait: t => t("tree:guide.tour.policyWait"), makes: ["policy"] },
      { request: t => t("tree:guide.countRequest"), ask: { say: t => t("tree:guide.tour.policyUse") }, wait: t => t("tree:guide.tour.taskWait"), makes: ["task"], open: MADE_REPORT,
        looks: reported("policy", t => t("tree:guide.tour.policyReport")) },
    ],
    end: { say: t => t("tree:guide.tour.policyEnd") },
  }),
  tour({
    id: "checks", practice: true,
    offer: { level: "rules", name: t => t("chrome:course.name.checks"), does: does("checks"),
      story: t => ({ now: [ai(t, t("tree:guide.story.pageDone")), you(t, t("tree:guide.story.dateAsked")), ai(t, t("tree:guide.story.fixed"))],
      then: [ai(t, t("tree:guide.story.pageMade")), set(t("tree:guide.story.check"), t("tree:guide.story.dateMissing")), ai(t, t("tree:guide.story.dateAdded"))] }),
      trouble: t => t("chrome:howItWorks.checks"), gain: t => t("chrome:howItWorks.checksLead"),
      cleared: t => t("chrome:howItWorks.checksCleared"), minutes: 4 },
    beats: [{
      request: t => t("tree:guide.checksRequest"), ask: { say: t => t("tree:guide.tour.checksAsk") }, wait: t => t("tree:guide.tour.taskWait"),
      makes: ["task", "check"], open: MADE_REPORT,
      looks: [
        { id: "checks-list", part: "checkList", until: "evidence", clear: ["foot", "overInput"], side: "left",
          when: f => f.on("openTask") && f.on("checkList"), say: t => t("tree:guide.tour.checksList") },
        { id: "checks-evidence", part: "evidence", side: "left", align: "start", next: true, say: t => t("tree:guide.tour.checksEvidence") },
        finished("checks"),
      ],
    }],
    end: { say: (t, f) => t(f.made.check ? "tree:guide.tour.checksEnd" : "tree:guide.tour.checksEndNone") },
  }),
  tour({
    id: "model", practice: true,
    offer: { level: "rules", name: t => t("chrome:course.name.model"), does: does("model"),
      story: t => {
        const asked = you(t, t("tree:guide.story.research"));
        return { now: [asked, ai(t, t("tree:guide.story.researched"), t("tree:guide.story.strong"))],
          then: [asked, set(t("tree:guide.story.models"), t("tree:guide.story.researchFast")), ai(t, t("tree:guide.story.researched"), t("tree:guide.story.fast"))] };
      },
      trouble: t => t("chrome:howItWorks.model"), gain: t => t("chrome:howItWorks.modelLead"),
      cleared: t => t("chrome:howItWorks.modelCleared"), minutes: 2 },
    beats: [{
      request: t => t("tree:guide.modelRequest"), ask: { say: t => t("tree:guide.tour.modelAsk") }, wait: t => t("tree:guide.tour.modelWait"), makes: ["order"],
      open: { part: "settings", until: "madeOrder", side: "bottom", align: "start", say: t => t("tree:guide.tour.modelOpen"),
        run: made => { if (made.project) useDialogStore.getState().openProject(made.project, "models"); else openSettings("models"); } },
      looks: [{ id: "model-set", part: "madeOrder", side: "bottom", align: "end", next: true, say: t => t("tree:guide.tour.modelSet") }],
    }],
    end: { say: t => t("tree:guide.tour.modelEnd") },
  }),
  tour({
    id: "review", practice: true,
    offer: { level: "rules", name: t => t("chrome:course.name.review"), does: does("review"),
      story: t => ({ now: [ai(t, t("tree:guide.story.pageDone")), you(t, t("tree:guide.story.totalAsked")), ai(t, t("tree:guide.story.fixed"))],
      then: [ai(t, t("tree:guide.story.pageMade")), set(t("tree:guide.story.otherAi"), t("tree:guide.story.totalWrong")), ai(t, t("tree:guide.story.totalFixed"))] }),
      trouble: t => t("chrome:howItWorks.review"), gain: t => t("chrome:howItWorks.reviewLead"),
      cleared: t => t("chrome:howItWorks.reviewCleared"), minutes: 5,
      tips: [{ label: t => t("chrome:howItWorks.twoModels"), request: t => t("tree:guide.twoModelsRequest") }] },
    beats: [
      { request: t => t("tree:guide.reviewRequest"), ask: { say: t => t("tree:guide.tour.reviewAsk") }, wait: t => t("tree:guide.tour.reviewWait"), makes: ["policy"] },
      { request: t => t("tree:guide.reviewedRequest"), ask: { say: t => t("tree:guide.tour.reviewUse") }, wait: t => t("tree:guide.tour.reviewedWait"), makes: ["task"], open: MADE_REPORT,
        looks: reported("review", t => t("tree:guide.tour.reviewReport", { details: t("reader:turns.work") })) },
    ],
    end: { say: t => t("tree:guide.tour.reviewEnd") },
  }),
  // Its subject is what the person really said, so it asks where they are, not in the practice project.
  tour({
    id: "conversations",
    offer: { level: "rules", name: t => t("chrome:course.name.conversations"), does: does("conversations"),
      story: t => ({ now: [you(t, t("tree:guide.story.dateFirst"), t("tree:guide.story.monday")), you(t, t("tree:guide.story.dateSecond"), t("tree:guide.story.wednesday")), you(t, t("tree:guide.story.dateThird"), t("tree:guide.story.friday"))],
      then: [you(t, t("tree:guide.story.findAsked")), ai(t, t("tree:guide.story.dateFound")), you(t, t("tree:guide.story.register")), checked(t)] }),
      trouble: t => t("chrome:howItWorks.conversations"), gain: t => t("chrome:howItWorks.conversationsLead"),
      cleared: t => t("chrome:howItWorks.conversationsCleared"), minutes: 7, useShown: useConversationSources },
    beats: [{ request: conversationRequest, ask: { say: t => t("tree:guide.tour.conversationsAsk") }, wait: t => t("tree:guide.tour.conversationsWait"), makes: ["task"], open: MADE_REPORT,
      looks: reported("conversations", t => t("tree:guide.tour.conversationsReport")) }],
    end: { say: t => t("tree:guide.tour.conversationsEnd") },
  }),
  tour({
    id: "automation", practice: true,
    offer: { level: "hands-off", name: t => t("chrome:course.name.automation"), does: does("automation"),
      story: t => {
        const words = t("tree:guide.story.sumUp"), done = ai(t, t("tree:guide.story.summed"));
        return { now: [you(t, words, t("tree:guide.story.youMorning")), done], then: [set(t("tree:guide.story.automation"), words), done] };
      },
      trouble: t => t("chrome:howItWorks.automation"), gain: t => t("chrome:howItWorks.automationLead"),
      cleared: t => t("chrome:howItWorks.automationCleared"), minutes: 4,
      tips: [{ label: t => t("chrome:howItWorks.failures"), request: t => t("tree:guide.failuresRequest") },
        { label: t => t("chrome:howItWorks.handOn"), request: t => t("tree:guide.handOnRequest") }] },
    screen: openAutomationsList,
    beats: [{
      request: t => t("tree:guide.dailyRequest"), ask: { say: t => t("tree:guide.tour.automationAsk") }, wait: t => t("tree:guide.tour.automationWait"),
      makes: ["automation", "delivered"],
      open: { part: "madeAutomation", until: "automationWindow", side: "bottom", align: "start", say: t => t("tree:guide.tour.automationOpen"),
        run: made => openAutomation(made.id, { pane: "about" }) },
      looks: [
        { id: "automation-about", part: "flow", side: "left", align: "start", next: true, say: t => t("tree:guide.tour.automationAbout") },
        // Tried once, it makes its Task now, as it would each morning.
        { id: "automation-try", part: "tryOut", completed: f => !!f.made.delivered, side: "bottom", align: "end", say: t => t("tree:guide.tour.automationTry") },
        { id: "automation-working", of: "delivered", part: "sentRow", side: "bottom", align: "start", completed: f => !!f.made.delivered && !f.made.delivered.working,
          say: t => t("tree:guide.tour.automationWorking") },
        { id: "automation-sent", of: "delivered", part: "sentRow", until: "openSent", side: "bottom", align: "start", when: f => !!f.made.delivered && !f.made.delivered.working,
          action: { label: t => t("tree:guide.open"), run: (_t, f) => { if (f.made.delivered) useViewStore.getState().openReader(f.made.delivered.id); } },
          say: t => t("tree:guide.tour.automationSent") },
        { id: "automation-report", of: "delivered", part: "sentReport", side: "left", align: "start", next: true, say: t => t("tree:guide.tour.automationReport") },
        finished("automation", "delivered"),
      ],
    }],
    end: { say: t => t("tree:guide.tour.automationEnd") },
  }),
  // The AI reads the same records and settings the screen shows, and proposes.
  tour({
    id: "analysis",
    offer: { level: "hands-off", name: t => t("chrome:course.name.analysis"), does: does("analysis"),
      story: t => ({ now: [{ by: "hand", name: t("tree:guide.story.byHand"), says: t("tree:guide.story.wonder") }],
      then: [you(t, t("tree:guide.story.proposalAsked")), ai(t, t("tree:guide.story.proposal")), you(t, t("tree:guide.story.goAhead")), checked(t)] }),
      trouble: t => t("chrome:howItWorks.analysis"), gain: t => t("chrome:howItWorks.analysisLead"),
      cleared: t => t("chrome:howItWorks.analysisCleared"), minutes: 3,
      tips: [{ label: t => t("chrome:howItWorks.weekly"), request: t => t("tree:guide.weeklyRequest") },
        { label: t => t("chrome:howItWorks.conflicts"), request: t => t("tree:guide.conflictsRequest") },
        { label: t => t("chrome:howItWorks.upkeep"), request: t => t("tree:guide.upkeepRequest") }] },
    beats: [{
      request: t => t("tree:guide.analysisRequest"), ask: { say: t => t("tree:guide.tour.analysisAsk") }, wait: t => t("tree:guide.tour.analysisWait"), makes: ["reply"],
      open: { part: "coordinator", until: "panel", side: "top", say: t => t("tree:guide.tour.analysisOpen"),
        run: () => useConversation.getState().setExpanded(true) },
      looks: [
        { id: "analysis-proposal", part: "panel", side: "right", align: "start", next: true,
          nextLabel: t => t("tree:guide.openAnalysis"), leave: () => { useConversation.getState().setExpanded(false); openAnalysis(); },
          say: t => t("tree:guide.tour.analysisProposal") },
        { id: "analysis-figures", part: "figures", side: "left", align: "start", next: true, when: () => true,
          say: t => t("tree:guide.tour.analysisFigures") },
      ],
    }],
    end: { say: t => t("tree:guide.tour.analysisEnd") },
  }),
];

/** One request going from hand to hand, on the page of who does what: who says it to whom, and what. */
export function rolesStory(t: TFunction): GuideStory["then"] {
  const one = (role: string) => t("tree:guide.story.aiRole", { role });
  const role = { you: t("reader:reportFeed.row.tag.you"), coordinator: one(t("reader:reportFeed.row.tag.coordinator")), owner: one(t("reader:reportFeed.row.tag.self")), member: one(t("reader:reportFeed.row.tag.member")) };
  const to = (from: keyof typeof role, on: keyof typeof role) => `${role[from]} → ${role[on]}`;
  return [you(t, t("tree:guide.story.pageAsked"), to("you", "coordinator")), ai(t, t("tree:guide.story.handedOn"), to("coordinator", "owner")),
    ai(t, t("tree:guide.story.helpAsked"), to("owner", "member")), ai(t, t("tree:guide.story.helped"), to("member", "owner")),
    ai(t, t("tree:guide.story.pageDone"), to("owner", "you"))];
}

/** Every guide there is, the offered ones in the order they are offered. */
export const GUIDES: readonly GuideDefinition[] = [FIRST_GUIDE, ...FEATURE_GUIDES, PHONE_GUIDE];
