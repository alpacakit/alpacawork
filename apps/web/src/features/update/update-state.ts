/**
 * The screen's side of updates: the one projection it reads (`update/status`, owned by the release Owner) and the
 * person's intents it sends through the existing update entries. Nothing here decides which candidate is valid, fixed or
 * retryable; every place (the gear's mark, the update button, the status line, the confirmation) draws `useUpdateStatus`.
 */
import { queryOptions, useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { updateOperationSchema, updateReviewSchema, updateStatusSchema, type UpdateStatus } from "@alpacawork/contract";
import { WEB_BUILD_HEADER, WEB_BUILD_META } from "@alpacawork/contract/control";
import { i18n } from "@alpacawork/i18n";
import { ApiError, createApi } from "@/data/client";
import { workspaceWriteBasis } from "@/data/connection";
import { usePersonalSettings, visibleSettingValue } from "@/data/personal-settings";
import { intentKey, isLiveWrite, useWriteIntentStore } from "@/data/write-intent";
import { queryClient } from "@/data/query-client";
import { useFrameSelector } from "@/data/workspace-store";
import { captureReadBoundary, readIndex, sameReadSession } from "@/data/read-model";
import { notify, recordFailure, useToasts } from "@/lib/notify";
import { useEffect, useState, useSyncExternalStore } from "react";
import { draftIdentity, useDraftStore } from "@/features/forms/draft-store";
import { composing } from "@/features/coordinator/editor/lifecycle";
import { APP_VERSION } from "@/lib/app-version";
import { useReloadHolds } from "./reload-holds";

const api = createApi();

/** What a confirmation sends, and what the release Owner's review resumes as it is: the operation's three values. */
type Resume = { opId: string; candidateId: string; reviewDigest: string };
export type { UpdateStatus };
/** New versions are looked for regularly; a switch under way is followed closely; one stopped for a person changes
 * only by what that person does elsewhere, so it is read again now and then. */
const CHECK_MS = 10 * 60_000, FOLLOW_MS = 3_000, ATTENTION_MS = 30_000;
const FOLLOWED = new Set<UpdateStatus["kind"]>(["fetching", "waiting", "applying", "recovering"]);
const NONE: UpdateStatus = { kind: "none" };
/**
 * Until when the status is followed closely whatever it says: a press is answered before the release has started on
 * it, so the status read just after may still show what was before (a failure, the version offered) for a moment.
 */
let followUntil = 0;
/** Pages that exist only to wait for the update (the page it holds): while one is shown, the status is followed closely. */
let waiting = 0;
export function useWaitingForUpdate() {
  useEffect(() => {
    waiting++;
    // The interval in force was chosen before: read now, so the next one is chosen with this page in view.
    void rereadStatus();
    return () => { waiting--; };
  }, []);
}
const AFTER_PRESS_MS = 60_000;
export const updateStatusQuery = (root: string) => queryOptions({
  queryKey: ["update-status", root] as const,
  queryFn: ({ signal }) => api.request("update/status", updateStatusSchema, signal),
  staleTime: 0,
  refetchInterval: (query) => { const kind = query.state.data?.kind;
    // Not read (the serve restarting in a switch, say): asked again soon, not at the next regular check.
    // A version that switches only while no agent works is read as often as one stopped for a person, whatever the count
    // read last: its button comes the moment none works and goes the moment one starts.
    return kind && FOLLOWED.has(kind) || Date.now() < followUntil || waiting > 0 ? FOLLOW_MS
      : kind === "attention" || needsNoRuns(query.state.data) || query.state.status === "error" ? ATTENTION_MS : CHECK_MS; },
  refetchIntervalInBackground: true,
});

const needsNoRuns = (status: UpdateStatus | undefined) => status?.kind === "available" && status.requiresNoRuns;
/** Every copy of the status read again (one per workspace the page has shown; "" before any index). */
const rereadStatus = () => queryClient.invalidateQueries({ queryKey: ["update-status"] });
/**
 * The projection as last read; none until read, and none when it cannot be read (no mark is better than a wrong one).
 * The bar's gear is drawn before the first index, so the root is read from the frame. While an update holds the
 * workspace (its switch not ended), nothing else can be read, the frame never comes, and the status is read alone.
 */
/** Whether the status has been read at all: until then, and when it cannot be read, nothing is said of it. */
export function useUpdateStatusKnown(): boolean {
  const root = useFrameSelector((data) => data?.info.root ?? null);
  return useQuery(updateStatusQuery(root ?? "")).data !== undefined;
}

/**
 * The skills an update to the candidate offered replaces, by name, as its confirmation says them (the release decides
 * them from what it installed); null while none is offered or not read yet.
 */
export function useUpdateTargets(candidateId: string | null): string[] | null {
  const root = useFrameSelector((data) => data?.info.root ?? null);
  const review = useQuery({ queryKey: ["update-review", root, candidateId] as const, enabled: !!candidateId,
    queryFn: () => readReview(candidateId!), staleTime: 60_000 });
  return review.data?.kind === "ready" ? review.data.skills : null;
}

export function useUpdateStatus(): UpdateStatus {
  const root = useFrameSelector((data) => data?.info.root ?? null);
  const status = useQuery(updateStatusQuery(root ?? "")).data ?? NONE;
  // "Done" stays recorded; once this page itself runs that version there is nothing left to load again.
  return status.kind === "done" && status.version === APP_VERSION ? NONE : status;
}

/**
 * Whether an update's switch is under way as the status was last read for the workspace shown: the serve
 * restarts in it, so being out of reach meanwhile is expected. Read from the shared cache, wherever it is drawn.
 */
export function useUpdateSwitching() {
  return useSyncExternalStore((changed) => queryClient.getQueryCache().subscribe(changed), () => {
    // Only the workspace shown now (a status left from another one says nothing of this one's reach).
    const kind = queryClient.getQueryData<UpdateStatus>(updateStatusQuery(readIndex(queryClient)?.root ?? "").queryKey)?.kind;
    // Done just after a press here: the serve restarts into the new version right after saying so.
    return kind === "fetching" || kind === "applying" || kind === "recovering" || kind === "done" && Date.now() < followUntil;
  });
}

/**
 * Whether a start asks first: as the settings row shows it (a save under way counts as its value), and while a save of
 * it is not known to have landed, it asks. Only a setting shown and known as off starts without asking.
 */
export function confirmSettingOn() {
  const state = usePersonalSettings.getState();
  const entry = state.root ? useWriteIntentStore.getState().entries[intentKey(state.root, "personal-setting:update.confirm", null)] : undefined;
  return isLiveWrite(entry?.status) || visibleSettingValue("update.confirm", state) !== false;
}

/**
 * The dialog's "show next time", saved through the personal settings' one save, which lets an earlier save of the same
 * setting end first. When that save does not take it (an earlier save of it not known, settings not read again), the
 * person is told which way to choose again, rather than lose the choice silently.
 */
async function saveConfirmSetting(on: boolean) {
  // A new choice supersedes the last one: its notice and watch end now, and an older save ending later says nothing.
  const mine = ++choices;
  watching?.(); notify.dismiss(NOT_SAVED);
  // The choice belongs to the read session it is made in, captured before its save is awaited.
  const boundary = captureReadBoundary(queryClient), root = usePersonalSettings.getState().root;
  const saved = await usePersonalSettings.getState().save("update.confirm", on);
  if (saved || mine !== choices) return;
  notify.error(on ? i18n.t("panels:update.settingNotSaved.on") : i18n.t("panels:update.settingNotSaved.off"), { id: NOT_SAVED });
  if (root && sameReadSession(queryClient, boundary)) closeOnceKept(on, boundary, root);
}
const NOT_SAVED = "update-confirm-not-saved";
/** Choices of "show next time" made so far; the latest one is the person's current intent. */
let choices = 0;
/** The one "not saved" notice's watcher; a later choice's replaces it. */
let watching: (() => void) | null = null;
/**
 * The "not saved" notice says the choice is not known to be kept. It belongs to the read session the choice was made
 * in: once that session's setting shows the choice with no save of it left open, the notice has nothing left to say and
 * closes. Another session (a restore, another workspace, the reads cleared), a later choice or closing it by hand ends
 * the watch; a value read in another session is never taken as this choice kept.
 */
function closeOnceKept(on: boolean, boundary: ReturnType<typeof captureReadBoundary>, root: string) {
  watching?.();
  const key = intentKey(root, "personal-setting:update.confirm", null);
  const check = () => {
    if (!useToasts.getState().toasts.some((toast) => toast.id === NOT_SAVED) || !sameReadSession(queryClient, boundary)) return stop();
    const state = usePersonalSettings.getState();
    // Only a value the settings' read Owner holds as current proves the choice kept; one still shown from an older read
    // (ready but not fresh) proves nothing yet.
    if (state.root !== root || isLiveWrite(useWriteIntentStore.getState().entries[key]?.status) || state.status !== "ready" || !state.fresh) return;
    if ((visibleSettingValue("update.confirm", state) !== false) !== on) return;
    notify.dismiss(NOT_SAVED); stop();
  };
  const stops = [useWriteIntentStore.subscribe(check), usePersonalSettings.subscribe(check), queryClient.getQueryCache().subscribe(check),
    useToasts.subscribe(check)];
  function stop() { stops.forEach((each) => each()); if (watching === stop) watching = null; }
  watching = stop;
}

const readReview = (candidateId?: string) =>
  api.request(`update/review${candidateId ? `?candidateId=${encodeURIComponent(candidateId)}` : ""}`, updateReviewSchema);
/** Nothing can be started or resumed now (the release keeps why in its logs): said so, to try again later. */
const unavailable = () => new ApiError(() => i18n.t("panels:update.unavailable"), "unavailable", "later", undefined, [], undefined);
/** The operation the screen shows is no longer the one the review is about: read the status again. */
const movedErrors = new WeakSet<object>();
const moved = () => { const error = new ApiError(() => i18n.t("panels:update.changed"), "conflict", "reread", undefined, [], undefined);
  movedErrors.add(error); return error; };

/**
 * Where a confirmation was read: the workspace and its read session. It counts only there; once the page shows another
 * workspace or a new read session (a restore, the reads cleared), it is closed unsent and the status read again.
 */
export type Place = { root: string; boundary: ReturnType<typeof captureReadBoundary> };
export const placeHere = (): Place => ({ root: readIndex(queryClient)?.root ?? "", boundary: captureReadBoundary(queryClient) });
const stillAt = (place: Place) => (readIndex(queryClient)?.root ?? "") === place.root
  && (place.boundary ? sameReadSession(queryClient, place.boundary) : !captureReadBoundary(queryClient));
/** What one confirmation starts: this version, from its review, overwriting the skills it names on this machine. */
export type Confirmation = { at: Place; candidateId: string; version: string; runs: number; requiresNoRuns: boolean; changes: string[] | null;
  skills: string[]; reviewDigest: string };
/** What this screen has under way: the confirmation open, and a press whose answer has not come. */
type Local = { confirm: Confirmation | null; sending: boolean };
export const useUpdateLocal = create<Local>(() => ({ confirm: null, sending: false }));

/** The one sentence a refused press says (each a literal key, so the translations are kept by their extraction). */
const startFailed = () => i18n.t("panels:update.failed");
async function send(work: () => Promise<unknown>, about: string, failed: () => string = startFailed) {
  if (useUpdateLocal.getState().sending) return;
  useUpdateLocal.setState({ sending: true });
  // Followed closely from the press itself: the status may change before the answer comes (a switch restarts the serve).
  followUntil = Date.now() + AFTER_PRESS_MS;
  try { await work(); }
  catch (error) {
    // Not known whether it was taken (no answer within the write's time, the serve restarting in a switch): nothing is
    // said, the status line says what became of it. Otherwise the one sentence for the person; why the release refused
    // stays in the record (and its logs), not on screen.
    if (error instanceof ApiError && error.retry === "check") recordFailure(error, about);
    // The screen's own word that the status moved on (look at the line now) is said; a refusal's reason is not.
    else notify.failure(error, { about, text: failed(), detail: error instanceof Error && movedErrors.has(error) ? i18n.t("panels:update.changed") : "" });
  }
  finally {
    useUpdateLocal.setState({ sending: false });
    followUntil = Date.now() + AFTER_PRESS_MS;
    await rereadStatus();
  }
}
const confirmUpdate = (body: Resume) =>
  api.request("update/confirm", updateOperationSchema, undefined, body, crypto.randomUUID(), workspaceWriteBasis());

/**
 * Start, or go on with, the update to `candidateId`, as its review now says. An operation already started for it is
 * resumed with the same three values (a retry never makes a new one). Otherwise a new one: asked once in the
 * confirmation, or at once when "confirm before updating" is off.
 */
type Shown = Pick<Confirmation, "version" | "runs" | "requiresNoRuns" | "changes">;
async function begin(candidateId: string, shown: Shown, at = placeHere()) {
  const review = await readReview(candidateId);
  if (!stillAt(at)) throw moved();
  if (review.kind !== "ready") throw unavailable();
  if (review.resume) return confirmUpdate(review.resume);
  const confirmation: Confirmation = { at, candidateId, ...shown, skills: review.skills, reviewDigest: review.reviewDigest };
  if (!confirmSettingOn()) return startConfirmed(confirmation);
  useUpdateLocal.setState({ confirm: confirmation });
}
const startConfirmed = (c: Confirmation) => confirmUpdate({ opId: crypto.randomUUID(), candidateId: c.candidateId, reviewDigest: c.reviewDigest });

/** Put off an update waiting for Runs: its operation is cancelled and the same version is offered again. */
export function postponeUpdate(opId: string) {
  return send(() => api.request("update/cancel", updateOperationSchema, undefined, { opId }, crypto.randomUUID(), workspaceWriteBasis()), "update postpone");
}
/** The update button's press: the review first, then the one confirmation (or the start itself). */
export function pressUpdate(status: Extract<UpdateStatus, { kind: "available" }>) {
  return send(() => begin(status.candidateId, { version: status.version, runs: status.runs, requiresNoRuns: status.requiresNoRuns, changes: status.changes }), "update start");
}
/** Try a failed update again: the same operation when the release still holds it, else a new one confirmed anew. */
export function retryUpdate(status: Extract<UpdateStatus, { kind: "failed" }>) {
  // A refusal for working agents is tried again after they ended: this version is the one that needs none.
  return send(() => begin(status.candidateId, { version: status.version, runs: 0, requiresNoRuns: !!status.runConflict, changes: null }), "update start");
}
/** The confirmation's Update: and (only from the dialog) whether to ask next time. */
export function approveStart(c: Confirmation, showNextTime: boolean) {
  useUpdateLocal.setState({ confirm: null });
  // Read in another workspace or session: nothing of it is saved or sent; the person is told and the status re-read.
  if (!stillAt(c.at)) return send(async () => { throw moved(); }, "update start");
  void saveConfirmSetting(showNextTime);
  return send(() => startConfirmed(c), "update start");
}
/**
 * An update that needs attention goes on with the same operation, as the release's review resumes it (its three values
 * as they were). When the review names no such operation, it cannot go on from here: said so, nothing sent.
 */
export function continueUpdate(status: Extract<UpdateStatus, { kind: "attention" }>) {
  return send(async () => {
    const at = placeHere();
    const review = await readReview();
    if (!stillAt(at)) throw moved();
    if (review.kind !== "ready" || !review.resume || review.resume.opId !== status.opId) throw unavailable();
    await confirmUpdate(review.resume);
  }, "update continue", () => i18n.t("panels:update.continueFailed"));
}

/** Whether an update has anything to show: offered, under way, stopped, failed or done (not the latest, not withdrawn). */
export const updateHasNews = (status: UpdateStatus) => status.kind !== "none" && status.kind !== "withdrawn";

/**
 * The page and the live feed name the browser build they serve. That also catches a CLI deployment whose package
 * version is unchanged. A development page has no packaged build identity, so it uses the update status instead.
 */
export function useReloadWhenUpdated({ serverBuild, status, incompatible, held }: {
  serverBuild: string | null; status: UpdateStatus; incompatible: boolean; held: boolean;
}) {
  const [pageBuild] = useState(() => document.querySelector<HTMLMetaElement>(`meta[name="${WEB_BUILD_META}"]`)?.content);
  const [reloading, setReloading] = useState(false);
  const [manualTarget, setManualTarget] = useState<string | null>(null);
  const editing = useReloadHolds((state) => state.holds.size > 0);
  const draftUnavailable = useDraftStore((state) => state.unavailable);
  const draftAtRisk = useDraftStore(hasVolatileDrafts);
  const loaded = pageBuild ? `build:${pageBuild}` : `version:${APP_VERSION}`;
  const nextBuild = pageBuild && serverBuild !== pageBuild ? serverBuild : null;
  const target = nextBuild ? `build:${nextBuild}` : pageBuild ? null
    : status.kind === "done" ? `version:${status.version}` : incompatible ? "unknown" : null;

  useEffect(() => {
    // A matching document proves the reload worked and re-arms this target for a future switch back to it.
    const key = reloadKey(loaded);
    try {
      if (sessionStorage.getItem(key) === null) return;
      sessionStorage.removeItem(key);
    } catch { return; }
    notify.info(i18n.t("panels:update.card.done"), { detail: i18n.t("panels:update.resumeHint") });
  }, [loaded]);
  useEffect(() => {
    if (!target || reloading || held || hasWorkAtRisk() || manualTarget === target) return;
    if (!draftUnavailable && reloadForVersion(target)) {
      setReloading(true);
      return;
    }
    if (!nextBuild) return;
    if (draftUnavailable) {
      setManualTarget(target);
      return;
    }
    const controller = new AbortController();
    void waitForBuild(target, nextBuild, controller.signal).then((ready) => {
      if (controller.signal.aborted || hasWorkAtRisk()) return;
      if (ready && !useDraftStore.getState().unavailable && reloadForVersion(target, undefined, true)) setReloading(true);
      else setManualTarget(target);
    });
    return () => controller.abort();
  }, [target, reloading, held, editing, draftAtRisk, draftUnavailable, nextBuild, manualTarget]);
  useEffect(() => {
    if (pageBuild && pageBuild === serverBuild && manualTarget) setManualTarget(null);
    if (!target || manualTarget !== target || incompatible || held || reloading) return;
    const id = "browser-reload-required";
    notify.info(i18n.t("panels:workspaceStop.updated"), {
      id, kept: true,
      detail: i18n.t("panels:workspaceStop.reloadHint"),
      action: { label: i18n.t("panels:update.reload"), run: () => reloadByRequest() },
    });
    return () => notify.dismiss(id);
  }, [target, manualTarget, incompatible, held, reloading, pageBuild, serverBuild]);
  return reloading;
}

function hasVolatileDrafts({ unavailable, entries }: ReturnType<typeof useDraftStore.getState>): boolean {
  return unavailable && Object.keys(entries).length > 0;
}

function hasWorkAtRisk(): boolean {
  return useReloadHolds.getState().holds.size > 0 || hasVolatileDrafts(useDraftStore.getState());
}

/** Every reload button lets the person protect work that became unsaved after the button appeared. */
export function reloadByRequest(reload: () => void = () => location.reload()): void {
  if (hasWorkAtRisk() && !window.confirm(i18n.t("panels:workspaceStop.reloadDiscard"))) return;
  reload();
}

/** A different port has its own browser storage, even for the same workspace. */
export function reconnectByRequest(reconnect: () => void): void {
  const drafts = Object.entries(useDraftStore.getState().entries);
  const editing = drafts.some(([key, draft]) => draft.status === "editing"
    && (draftIdentity(key)[1] !== "coordinator" || composing(draft.values)));
  const sending = Object.values(useWriteIntentStore.getState().entries).some(intent => isLiveWrite(intent.status));
  const workAtRisk = hasWorkAtRisk() || editing || sending;
  if (workAtRisk && !window.confirm(i18n.t("panels:workspaceStop.reconnectDiscard"))) return;
  reconnect();
}

/**
 * Reserve each step before taking it, so a stale page, an interrupted request, or a reconnect
 * cannot start the same step again. A tab that cannot write the record leaves recovery to the user.
 */
const reloadKey = (target: string) => `alpacawork:reload-attempt:${target}`;
type ReloadStep = "initial-reload" | "first-check" | "second-check" | "retry-reload";
function reserveReloadStep(target: string, previous: readonly (ReloadStep | null)[], next: ReloadStep): boolean {
  try {
    const key = reloadKey(target);
    const current = sessionStorage.getItem(key);
    if (!previous.some((step) => step === current)) return false;
    sessionStorage.setItem(key, next);
    return true;
  } catch {
    return false;
  }
}

/** Resume any available HTML check even if the previous checking effect was interrupted. */
async function waitForBuild(target: string, build: string, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  if (reserveReloadStep(target, ["initial-reload"], "first-check")) {
    if (await canReadBuild(build, signal)) return true;
    if (signal.aborted) return false;
    await new Promise<void>((resolve) => setTimeout(resolve, 1000));
  }
  return !signal.aborted && reserveReloadStep(target, ["first-check"], "second-check") && canReadBuild(build, signal);
}

/** A non-navigation request for the HTML bypasses the Service Worker's offline shell. */
async function canReadBuild(build: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(location.href, {
      cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (!response.ok || response.headers.get(WEB_BUILD_HEADER) !== build) {
      await response.body?.cancel();
      return false;
    }
    await response.arrayBuffer();
    return !signal.aborted;
  } catch {
    return false;
  }
}

export function reloadForVersion(target: string, reload: () => void = () => location.reload(), retry = false): boolean {
  const reserved = retry
    ? reserveReloadStep(target, ["first-check", "second-check"], "retry-reload")
    : reserveReloadStep(target, [null], "initial-reload");
  if (!reserved) return false;
  reload();
  return true;
}
