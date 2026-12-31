import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useInfiniteQuery, useIsMutating, useQueries } from "@tanstack/react-query";
import { z } from "zod";
import { userTurn } from "@alpacawork/contract";
import { isFinished } from "@alpacawork/contract/branch";
import { useShallow } from "zustand/react/shallow";
import { useEveryTaskIndex, useHomeList, useListPlace, useWorkspaceInfo } from "@/data/queries";
import { ApiError, READ_RETRIES, unreachable } from "@/data/client";
import { api, resources } from "@/data/resources";
import { useCoarsePointer } from "@/lib/input-capabilities";
import { PUSH_CHANGE, pushSupported } from "@/data/push";
import { recordFailure } from "@/lib/notify";
import { somethingOpened, useDialogStore } from "@/state/dialog-store";
import { useDeviceValue } from "@/lib/device-storage";
import { useNarrow, useCurrentReader, useViewStore } from "@/state/view-store";
import { useConversation } from "@/features/coordinator/coordinator";
import { currentInputDraftValues, inputSetAside, returnSetAside, useInputDraftKey, useInputDraftSelector } from "@/features/coordinator/editor/draft";
import { hasContent, serialize, taskReferencesIn, textDocument, type Document } from "@/features/coordinator/editor/document";
import { givenBack, guideAsked, holdsTheirs } from "@/features/coordinator/editor/lifecycle";
import { outgoing, outgoingItem } from "@/features/coordinator/editor/outbox";
import { graceReady } from "@/data/send-grace";
import { useDraftStore } from "@/features/forms/draft-store";
import { useSitting } from "@/features/reader/next-question";
import { readerOutcome } from "@/features/reader/submission";
import { useSubmittedTurns } from "@/features/reader/submitted-turns";
import type { Task } from "@/data/types";
import { laidOut } from "./balloon-frame";
import { going, guideStage, moveGuide, type GoingStage, type Made } from "./guide-state";
import { showPractice, usePracticeProject } from "./practice";
import { advanceGuide, hasClose, stillReads, finishedHere, guideScreen, partSelector, partsOf, startsGuide, turnKind, type GuideDefinition,
  type GuideFacts, type GuideRead, type GuideScreen } from "./guide-definition";
import { GUIDES } from "./guides";
import { PASSING, RECORDS, type RecordKind } from "./records";

const NO_TURNS: readonly CoordinatorTurn[] = [];
const NO_TASKS: readonly string[] = [];
/** A message of the conversation not answered yet: waiting its turn, being handed over, or being worked on. */
const UNDER_WAY = new Set(["queued", "sending", "joined", "running"]);

/** A mark (#, / or ;) with nothing chosen from its list yet, at the end of the input's words: not something to send. */
const CHOOSING = /(?:^|\s)[#/;；]\s*$/;

/** What the guide reads of one message of the conversation: when it was sent, and how far it has gone. */
export type CoordinatorTurn = { id: string; at: string; status: string; ask?: string };

/**
 * What the guide knows of the coordinator, from its conversation and what this device is still sending to it (by
 * request ID, its grace included):
 * - `sent`: a message of the guide's (`ours`, by its ID) is in the conversation from after `since` (the guide's start),
 *   or is still being sent;
 * - `busy`: a message is still being sent, or one in the conversation is not answered yet (a request, an answer, or
 *   one more alike);
 * - `failed`: the last of the guide's messages failed, and nothing is under way.
 */
export function coordinatorFacts({ since, turns, sending, ours = () => true }: {
  since: number | null; turns: readonly CoordinatorTurn[]; sending: readonly string[]; ours?: (id: string) => boolean;
}): Pick<GuideFacts, "sent" | "busy" | "failed"> {
  const busy = sending.length > 0 || turns.some(turn => UNDER_WAY.has(turn.status));
  const mine = since === null ? [] : turns.filter(turn => Date.parse(turn.at) >= since && ours(turn.id));
  return {
    sent: since !== null && sending.some(ours) || mine.length > 0,
    busy,
    failed: !busy && mine.at(-1)?.status === "failed",
  };
}

/** This browser's own subscription, as last read: being read, the read failed, or read (held or not), with the permission then. */
export type SubscriptionRead = "reading" | "failed" | { permission: NotificationPermission; subscribed: boolean };
/**
 * Notifications are off on this browser, as it has itself made sure: it can receive them (`supported`), the person has
 * not blocked them, and its subscription was read and there is none. Anything not known (being read, a failed read) is
 * not off. Whether serve still lists a subscription held here is for Settings, not for the guide.
 */
export const pushOff = (supported: boolean, read: SubscriptionRead) =>
  supported && typeof read === "object" && read.permission !== "denied" && !read.subscribed;

/**
 * pushOff, read only while `enabled` (a step left reads it): as the screen opens, as each dialog closes (Settings is where
 * notifications are turned on), as starting or stopping them there ends (PUSH_CHANGE; not read while it runs), and as
 * the page comes back into view or into focus (changed in another tab or in the browser's settings). Each read starts
 * anew (undefined), and only the read begun last is used: one made moot while the Service Worker is awaited
 * reads no subscription.
 */
function usePushOff(guide: GuideDefinition, enabled: boolean): boolean | undefined {
  const dialog = useDialogStore(somethingOpened);
  const changing = useIsMutating({ mutationKey: PUSH_CHANGE }) > 0;
  const [read, setRead] = useState<SubscriptionRead>("reading");
  const [looked, setLooked] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const back = () => { if (document.visibilityState === "visible") setLooked(count => count + 1); };
    document.addEventListener("visibilitychange", back);
    addEventListener("focus", back);
    return () => { document.removeEventListener("visibilitychange", back); removeEventListener("focus", back); };
  }, [enabled]);
  useEffect(() => {
    setRead("reading");
    if (!enabled || dialog || changing || !pushSupported()) return;
    // A read begun after this one, or the step put away (here, or in another tab as stored now: stillReads), makes this
    // one moot: then nothing more is read for it.
    let latest = true;
    navigator.serviceWorker.ready.then((registration) => latest && stillReads(guide, guideStage(guide).get(), "push") ? registration.pushManager.getSubscription().then((subscription) => {
      if (latest) setRead({ permission: Notification.permission, subscribed: subscription !== null });
    }) : undefined).catch((error: unknown) => { recordFailure(error, "push subscription read"); if (latest) setRead("failed"); });
    return () => { latest = false; };
  }, [guide, enabled, dialog, changing, looked]);
  return enabled && pushSupported() && read === "reading" ? undefined : enabled && pushOff(pushSupported(), read);
}

/** Longer than the slowest read of what a request makes (records.ts), so a reply that changed something is not taken for one that did not. */
const SETTLE_MS = 3000;
/** `value`, once it has held for `ms`; false until then, and as soon as it no longer holds. */
function useHeldFor(value: boolean, ms: number): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!value) return;
    const timer = setTimeout(() => setHeld(true), ms);
    return () => { clearTimeout(timer); setHeld(false); };
  }, [value, ms]);
  return value && held;
}

/**
 * Whether work handed on since the guide began is still to change something: a Task made since `at`, until it is the
 * person's turn there (its report is in a moment before that turn begins). Work that stopped still is, once gone on with.
 */
export const handedOnSince = (tasks: Iterable<Task>, at: number): boolean =>
  standingSince(tasks, at).some(({ state, ball }) => state === "todo" || state === "doing" || state === "error" || !userTurn(ball));
/**
 * The Tasks made since `at` that are still to come to an end. One put on hold counts as not there, like one finished or
 * stopped; a project, listed among them, is no work.
 */
export const standingSince = (tasks: Iterable<Task>, at: number) => [...tasks].filter(({ kind, state, createdAt }) =>
  kind !== "project" && !!createdAt && Date.parse(createdAt) >= at && !isFinished(state) && state !== "held");

/** What the input held when the first step was shown again (at `at`), and whether it still holds just that. */
type FoundDraft = { at: number; written: string; same: boolean } | null;
/**
 * While the first step is shown again, what the input already held then is not the person writing: only a change to
 * it is, so that step stays until they write, send or close it. `written` is the input as it is now.
 */
export function foundDraft(stage: GoingStage, written: string, before: FoundDraft): FoundDraft {
  if (stage.stage !== "started" || !stage.intro) return null;
  const kept = before?.at === stage.at ? before.written : written;
  return { at: stage.at, written: kept, same: kept === written };
}

/**
 * The rows awaiting the person, as the list's own rows have them (so the guide never says to open a row that is open
 * already), and which of them is `selected` in the detail. A row whose turn the person has already answered from here
 * (an answer sent, Done pressed: `submitted`, by the rule the reader passes rows over with) is not theirs any
 * more, while it still stands in the list for the moment it can be taken back.
 */
export function awaiting(rows: readonly { taskId: string; section: string }[], byId: ReadonlyMap<string, Task>, submitted: (task: Task) => boolean,
  selected: string | null): Pick<GuideFacts, "questions" | "results" | "open"> {
  let questions = 0, results = 0, open: GuideFacts["open"] = null;
  for (const row of rows) {
    if (row.section !== "review") continue;
    const task = byId.get(row.taskId);
    if (!task || submitted(task)) continue;
    const kind = turnKind(task);
    if (kind === "question") questions++; else results++;
    if (row.taskId === selected) open = kind;
  }
  return { questions, results, open };
}

/** One press of Done the reader holds: which press it was (its send), and the Task it was pressed on. */
export type DonePress = { press: string; task: string };
/** The presses of Done held when this guide began (at `at`), and the Tasks Done was pressed on since (`fresh`). */
type DoneBefore = { at: number | null; presses: readonly string[]; fresh: readonly string[] } | null;
/**
 * Done pressed since the guide began: the reader keeps what was pressed for as long as the page is open, so a press it
 * already held when the guide started (again) is not this guide's; a new press on the same Task is. `done` is the
 * presses it holds now.
 */
export function doneSince(stage: GoingStage, done: readonly DonePress[], before: DoneBefore): NonNullable<DoneBefore> {
  const at = stage.stage === "started" ? stage.at : before?.at ?? null;
  const presses = before && before.at === at ? before.presses : stage.stage === "started" ? done.map(each => each.press) : before?.presses ?? [];
  return { at, presses, fresh: done.filter(each => !presses.includes(each.press)).map(each => each.task) };
}

const stateRead = z.object({ task: z.object({ state: z.string(), lifecycle: z.string() }), row: z.object({ projectId: z.string().nullable() }) });
/** The one project a guide is gone through in: null while there is none, undefined where it is gone through anywhere. */
type GuideProject = string | null | undefined;
const inProject = (task: { projectId?: string | null }, project: GuideProject) => project === undefined || task.projectId === project;
/**
 * Each of `ids`' state as the server says it now: the list's row while it holds one; once the list lets it go (finished,
 * stopped, or anything else), the Task read again from the server, each time it is let go and on each load. Undefined
 * while the read is pending, null when the Task is deleted, is not in the guide's `project`, or the read failed permanently.
 */
function useFinishedHere(ids: readonly string[], byId: ReadonlyMap<string, Task>, project: GuideProject) {
  const root = useWorkspaceInfo((info) => info.root);
  const reads = useQueries({ queries: ids.map(id => ({
    queryKey: ["guide-task-state", root, id] as const,
    queryFn: ({ signal }: { signal: AbortSignal }) => api.request(`task/view?task=${encodeURIComponent(id)}`, stateRead, signal).then(({ task, row }) => task.lifecycle === "deleted" ? null : { state: task.state, projectId: row.projectId }),
    enabled: !byId.has(id), staleTime: 0,
    retry: (count: number, error: Error) => count < READ_RETRIES && (unreachable(error) || error instanceof ApiError && error.code === "unavailable"),
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  })) });
  return finishedHere(ids.map((id, index) => {
    const listed = byId.get(id);
    if (listed) return inProject(listed, project) ? listed.state : null;
    const read = reads[index]!;
    if (read.fetchStatus !== "idle") return undefined;
    return read.isError || !read.data || !inProject(read.data, project) ? null : read.data.state;
  }));
}

/**
 * The Tasks asked for in the guide's `project` and finished since `at`, as the server lists them, so one finished while the guide was put aside,
 * or before this load of the page, is known. Read only for a time given, and where any Task is finished; the rows read
 * join the workspace's Tasks (serverReadFacts). `unread`: they are being read (again), or could not be.
 */
function useFinishedSince(at: number | null, project: GuideProject) {
  const { root, any } = useWorkspaceInfo(useShallow(info => ({ root: info.root, any: (info.counts.closed.root?.finished ?? 0) > 0 })));
  const wanted = at !== null && any;
  const { data, isFetching } = useInfiniteQuery({ ...resources.finished(root, null), enabled: wanted });
  const ids = wanted ? data?.pages.flatMap(page => page.rows).filter(row => !row.madeBy && inProject(row, project) && !!row.createdAt && Date.parse(row.createdAt) >= at).map(row => row.id) : undefined;
  return { ids: ids ?? NO_TASKS, unread: wanted && (isFetching || !data) };
}

/** Clears a guide going on where its steps are not said, once what was asked for from there is finished. */
export function useClearElsewhere(guide: GuideDefinition) {
  const stage = useGoingGuide(guide);
  const practice = usePracticeProject() ?? null;
  const finished = useFinishedSince(stage?.at ?? null, guide.practice && practice).ids.length > 0;
  useEffect(() => { if (stage && finished) moveGuide(guide, stage, { stage: "done", read: true }); }, [finished]);
}

/**
 * This screen's kind (guideScreen), by the app's one rule for a phone's layout (useNarrow). A guide of the other kind of
 * screen keeps its stage as it is, so it goes on once the screen is opened on that kind; a computer's, on a phone, the
 * welcome says so (Welcome).
 */
export const useGuideScreen = (): GuideScreen | null => guideScreen(useNarrow(), useCoarsePointer());

export const useGuideStage = (guide: GuideDefinition) => useDeviceValue(guideStage(guide));
/** This browser's guide while it goes on; null when it never started, is put aside or is over (then nothing else is read for it). */
export const useGoingGuide = (guide: GuideDefinition): GoingStage | null => going(useGuideStage(guide));

/**
 * Starts the guides that start by themselves (startsGuide): read from the stored stages, the screen and the workspace's
 * counts alone, so a browser whose guide is over, or never starts, opens no draft and reads no conversation for it.
 * Mounted once, beside the balloon, so a stage is written by one owner only.
 */
export function useGuideStart() {
  // GUIDES is fixed, so these are the same hooks every render.
  const stored = GUIDES.map(useGuideStage);
  const begun = GUIDES.some((guide, at) => guide.kind === "course" && stored[at] !== null);
  const opening = { screen: useGuideScreen(), welcome: useListPlace() === "welcome", tasks: useWorkspaceInfo((info) => info.counts.tasks.root ?? 0) };
  const starting = GUIDES.filter((guide, at) => startsGuide(guide, stored[at]!, opening, begun));
  // Begun unasked, it makes no project: where the practice one is gone, the guide's own button does (GuideDefinition.practice).
  useEffect(() => { for (const guide of starting) { moveGuide(guide, null, { stage: "started", at: Date.now(), seen: [] }); if (guide.practice) showPractice(); } },
    [starting.map(guide => guide.id).join()]);
}

/**
 * What the guide's request made or changed, by kind: the first thing of it that was not there before (`known`, noted as
 * the guide begins), kept in the stage from then on (`made`) and `gone` once it is not there any more. What is
 * the person's turn (PASSING) is not kept, and counts only in the project in view (`inView`), where its row can be
 * pointed at. Gone through in one `project`, only what is there counts. The balloon is mounted per guide, so the readers, and the hooks
 * they are, stay the same ones for its whole life.
 */
export function useMade(makes: readonly RecordKind[], stage: GoingStage, tasks: ReadonlyMap<string, Task>, project?: string | null, inView: string | null = null) {
  const at = stage.stage === "started" ? stage.at : null;
  const known = stage.stage === "started" ? stage.known : undefined;
  const kept: Made = stage.stage === "started" && stage.made || {};
  const read = makes.map(kind => {
    const where = project === undefined && PASSING.has(kind) ? inView ?? undefined : project;
    return [kind, RECORDS[kind]({ since: at ?? Infinity, tasks, made: kept, project })
      ?.filter(each => where === undefined || !each.project || each.project === where)] as const;
  });
  const all = read.every(([, records]) => records !== undefined);
  const made: GuideFacts["made"] = {};
  /** Made and not yet kept. */
  const found: Made = {};
  for (const [kind, records] of read) {
    const own = kept[kind];
    if (own) {
      made[kind] = records ? records.find(each => each.id === own.id) ?? { ...own, gone: true } : own;
      continue;
    }
    const first = known && records ? records.find(each => !each.pending && !known.includes(`${kind}:${each.key}`)) ?? null : undefined;
    made[kind] = first;
    if (first && !PASSING.has(kind)) found[kind] = first;
  }
  return {
    /** What to note as already there, once, as the guide begins. */
    noting: makes.length > 0 && all && at !== null && !known ? read.flatMap(([kind, records]) => records!.map(each => `${kind}:${each.key}`)) : undefined,
    read: all, made, found,
  };
}

/** How often the parts that steps wait for are looked for: they come and go with the data and the layout. */
const PRESENT_POLL_MS = 250;
const everyPoll = (notify: () => void) => {
  const timer = setInterval(notify, PRESENT_POLL_MS);
  return () => clearInterval(timer);
};
/** Which of the guide's parts are on the screen (GuideFacts.on), as last seen; held as it was while `held`. */
function usePresent(guide: GuideDefinition, made: GuideFacts["made"], held: boolean): GuideFacts["on"] {
  const parts = [...new Set(guide.steps.flatMap(partsOf))];
  const last = useRef("");
  const present = useSyncExternalStore(everyPoll, () => held ? last.current : last.current = parts.filter(part => {
    const selector = partSelector(part, made);
    return !!selector && [...document.querySelectorAll(selector)].some(laidOut);
  }).join(" "));
  return part => present.split(" ").includes(part);
}

/** A send from here the person can still take back ("about to send"), into the input it left. */
const stillHeld = (item: { stage: string; due?: number }) => item.stage === "queued" && !graceReady(item.due);

/**
 * Puts the person's set-aside writing back once the input holds nothing and nothing sent from here can still be taken
 * back into it. Used while no walkthrough goes on.
 */
export function useReturnSetAside() {
  const key = useInputDraftKey();
  const aside = useDeviceValue(inputSetAside);
  const ready = useConversation(state => state.conversation !== null);
  const root = useConversation(state => state.root);
  const room = useInputDraftSelector(key, values => !!aside && !!givenBack(values, aside));
  const held = useDraftStore(state => outgoing(state.entries, root).some(item => !item.cancelled && !item.taken && stillHeld(item)));
  useEffect(() => { if (ready && room && !held) returnSetAside(key); }, [key, ready, room, held]);
}

/**
 * What the coordinator has from the person: sent from here and not in its conversation yet (its grace, "about to
 * send", included), and the conversation's own messages.
 */
function useCoordinatorTurns() {
  const root = useConversation(state => state.root);
  const turns = useConversation(state => state.conversation?.turns) ?? NO_TURNS;
  const sendingKey = useDraftStore(state => outgoing(state.entries, root)
    .filter(item => !item.taken && !item.cancelled && item.stage !== "refused" && !turns.some(turn => turn.id === item.requestId))
    .map(item => item.requestId).join("\0"));
  const sending = useMemo(() => sendingKey ? sendingKey.split("\0") : NO_TASKS, [sendingKey]);
  return { root, turns, sending };
}

/** Whether something the person sent is not answered yet (coordinatorFacts). */
export function useCoordinatorBusy() {
  const { turns, sending } = useCoordinatorTurns();
  return coordinatorFacts({ since: null, turns, sending }).busy;
}

/**
 * The step of a guide going on (guide-definition.ts), from what the screen already holds: the Tasks in the workspace,
 * its rows awaiting the person (a question, or a report) and those still worked on (and whether an AI is on them), what
 * the coordinator has from the person (coordinatorFacts), what the input holds, and whether the Task open in the detail
 * is the person's turn or being worked on. Only
 * mounted while the guide goes on: it opens the input's draft.
 */
export function useGuide(guide: GuideDefinition, stage: GoingStage, reads: ReadonlySet<GuideRead>, presented: string | null, held: boolean) {
  const index = useEveryTaskIndex();
  const { rows, counts: home } = useHomeList();
  const tasks = useWorkspaceInfo((info) => info.counts.tasks.root ?? 0);
  // Done pressed on a Task here, as the reader keeps it (its next-question deck), since this guide began (doneSince),
  // with those the stage keeps; counted while the server says the Task is finished (finishedHere).
  // Each press by its send (or, with none, the turn it was pressed on), so pressing again on the same Task is new.
  const doneKeys = useSitting(useShallow(state => Object.entries(state.departures)
    .filter(([, each]) => each.answer === "done" && readerOutcome(each.status()) === "kept")
    .map(([task, each]) => JSON.stringify([each.id ?? `turn:${each.turn}`, task]))));
  const doneBefore = useRef<DoneBefore>(null);
  doneBefore.current = doneSince(stage, doneKeys.map(key => { const [press, task] = JSON.parse(key) as [string, string]; return { press, task }; }), doneBefore.current);
  // Kept and read only where the guide has a close (hasClose): a phone's keeps none, and reads no Task for it.
  const closes = hasClose(guide);
  const fresh = closes ? doneBefore.current.fresh : NO_TASKS;
  // The Task seen in the detail: open there, and not under the card that says every turn is answered.
  const shown = useCurrentReader(reader => reader.task);
  const answeredAll = useSitting(state => state.emptied?.taskId ?? null);
  // What another project's list and detail show is none of a guide's that is gone through in the practice project.
  const practice = usePracticeProject() ?? null, inView = useViewStore(state => state.project);
  const away = !practice || inView !== practice, apart = !!guide.practice && away;
  const selected = apart || shown === answeredAll ? null : shown;
  // The rows awaiting the person, and which of them is seen in the detail (awaiting).
  const { submitted } = useSubmittedTurns();
  const awaited = awaiting(apart ? [] : rows, index.byId, submitted, selected);
  const { questions, results } = awaited;
  let { open } = awaited;
  const working = apart ? 0 : (home?.doing ?? 0) + (home?.todo ?? 0) + (home?.awaited ?? 0);
  const opened = selected ? index.byId.get(selected) : undefined;
  // Seen in the detail and not the person's turn: being worked on, where the AI on it can be stopped.
  if (!open && opened?.state === "doing") open = "working";
  const { root, turns, sending } = useCoordinatorTurns();
  const soon = sending.length > 0;
  // Gone through in the practice project, only what is about it, or a Task of it, is the guide's to send. What names no
  // project or Task (the person can take the label off) is about the project it is written in or sent from (`from`).
  const practised = !!guide.practice;
  const about = useCallback((doc: Document, from: string | null) => {
    if (!practised) return true;
    const named = [...taskReferencesIn(doc, [])];
    return !!practice && (named.length ? named.some(id => id === practice || index.byId.get(id)?.projectId === practice) : from === practice);
  }, [practised, practice, index]);
  // What the input holds now: anything to send (foundDraft), and a label.
  const draftKey = useInputDraftKey();
  const introAt = !apart && stage.stage === "started" && stage.intro ? stage.at : null;
  // Snapshot what the input held when the intro began, or when its project came into view; depend only on introAt and draftKey so
  // unrelated progress fields on `stage` (cursor, active, seen) do not overwrite the baseline mid-typing.
  const baseline = useMemo<FoundDraft>(() => introAt === null ? null
    : foundDraft({ stage: "started", at: introAt, intro: true, seen: [] }, currentInputDraftValues(draftKey).doc ?? "", null), [introAt, draftKey]);
  const { drafting, theirs, asked } = useInputDraftSelector(draftKey, (values, doc) => {
    const current = doc();
    const same = foundDraft(stage, values.doc ?? "", baseline)?.same ?? false;
    const asked = guideAsked(values, current);
    return {
      drafting: hasContent(current) && (asked === guide.id || !same && about(current, inView)) && !CHOOSING.test(serialize(current)),
      theirs: holdsTheirs(values),
      asked,
    };
  });
  const aside = useDeviceValue(inputSetAside) !== null;
  // Settings hold the app and phone steps wherever the pointer is not a touch (SettingsDialog).
  // Read only while a step left reads it (stepsLeft).
  const pushOffHere = usePushOff(guide, reads.has("push"));
  const since = stage.stage === "started" ? stage.at : null;
  // The conversation does not say where a message was sent from: what was the guide's while being sent stays so there.
  const sentHere = useRef<ReadonlySet<string>>(new Set());
  const ours = useMemo(() => {
    if (since === null) return new Set<string>();
    const going = sending.filter(id => { const item = outgoingItem(useDraftStore.getState().entries, root, id); return !!item && about(item.doc, item.project); });
    if (going.some(id => !sentHere.current.has(id))) sentHere.current = new Set([...sentHere.current, ...going]);
    return new Set([...going, ...turns.filter(turn => Date.parse(turn.at) >= since
      && (sentHere.current.has(turn.id) || about(textDocument(turn.ask ?? ""), null))).map(turn => turn.id)]);
  }, [since, turns, sending, root, about]);
  const coordinator = coordinatorFacts({ since, turns, sending, ours: id => ours.has(id) });
  const sent = coordinator.sent || !!stage.sent;
  const finished = useFinishedSince(sent ? stage.at : null, guide.practice && practice);
  const pressed = closes ? [...new Set([...stage.finished ?? [], ...fresh, ...finished.ids])] : NO_TASKS;
  const doneHere = useFinishedHere(pressed, index.byId, guide.practice && practice);
  const { noting, read, made, found } = useMade(guide.makes ?? [], stage, index.byId, guide.practice && practice, inView);
  const on = usePresent(guide, made, held);
  // A Task the guide has the person finish, finished by Done pressed on this page (GuideStep.closes).
  const closed = guide.steps.some(({ closes: kind }) => {
    const own = kind && made[kind];
    return !!own?.gone && doneBefore.current!.fresh.includes(own.id);
  });
  const own = guide.practice ? [...index.byId.values()].filter(each => each.projectId === practice) : [...index.byId.values()];
  const quiet = read && !finished.unread && !coordinator.busy;
  const settled = useHeldFor(quiet && !handedOnSince(own, stage.at), SETTLE_MS);
  const lost = useHeldFor(quiet && sent && !standingSince(own, stage.at).length, SETTLE_MS);
  // What is read now is noted on the round it was read for: a round begun by this very step leaves it behind.
  const noted: GoingStage = stage.stage !== "started" ? stage : { ...stage, ...noting && { known: noting },
    ...Object.keys(found).length && { made: { ...stage.made, ...found } } };
  // Kept once the coordinator has it, on the round it was sent in: one begun by this very step leaves it behind.
  const facts: GuideFacts = { made, on, settled, lost, stage: sent && !soon ? { ...noted, sent: true } : noted, away, tasks, doneHere, unknownReviews: !apart && rows.some(row => row.section === "review" && !index.byId.has(row.taskId)), questions, results, working, ...coordinator, sent, soon, drafting, asked, theirs, aside, reading: selected !== null, open,
    pushOff: pushOffHere };
  const ready = useConversation(state => state.conversation !== null);
  const progress = ready ? advanceGuide(guide, facts, presented) : null;
  const next = progress?.next ?? stage;
  const adding = fresh.filter(id => !stage.finished?.includes(id));
  const saved = next.stage === "done" ? next : { ...next, ...adding.length && { finished: [...stage.finished ?? [], ...adding] } };
  const from = JSON.stringify(stage), to = JSON.stringify(saved);
  useEffect(() => { if (ready && from !== to) moveGuide(guide, stage, saved); }, [ready, from, to]);
  return { entry: progress?.entry, again: !!progress?.again, facts, closed };
}
