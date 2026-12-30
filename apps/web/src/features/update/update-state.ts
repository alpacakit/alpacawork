import { queryOptions, useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { releaseTagUrl, updateOperationSchema, updateReviewSchema, updateStatusSchema, type UpdatePhase, type UpdateStatus } from "@alpacawork/contract";
import { WEB_BUILD_HEADER, WEB_BUILD_META } from "@alpacawork/contract/control";
import { i18n } from "@alpacawork/i18n";
import { ApiError, createApi } from "@/data/client";
import { waitToSend, waitUntil, workspaceWriteBasis } from "@/data/connection";
import { queryClient } from "@/data/query-client";
import { useFrameSelector } from "@/data/workspace-store";
import { captureReadBoundary, readIndex, sameReadSession } from "@/data/read-model";
import { notify, recordFailure } from "@/lib/notify";
import { createElement, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { hasOriginBoundInput, useDraftStore } from "@/features/forms/draft-store";
import { APP_VERSION } from "@/lib/app-version";
import { desktopShell } from "@/lib/desktop-shell";
import { deviceValue, type DeviceValue } from "@/lib/device-storage";
import { hasVolatileDrafts, hasWorkAtRisk, useHoldRecentInput, useReloadHolds } from "./reload-holds";
import { isSwitchingUpdate, presentUpdates } from "./update-presentation";
import type { DesktopLeave, DesktopUpdateState, DesktopUpdatesBridge } from "@alpacawork/contract/desktop-workspace";

const api = createApi();

/** What a confirmation sends, and what the release Owner's review resumes as it is: the operation's three values. */
type Resume = { opId: string; candidateId: string; reviewDigest: string };
export type { UpdateStatus };
/** New versions are looked for regularly; a switch under way is followed closely; one stopped for a person changes
 * only by what that person does elsewhere, so it is read again now and then. */
const CHECK_MS = 10 * 60_000, FOLLOW_MS = 3_000, ATTENTION_MS = 30_000;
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
// The same server answers before and after the first index. A change of workspace or generation retires
// this query along with the other reads.
export const updateStatusQuery = queryOptions({
  queryKey: ["update-status"] as const,
  queryFn: ({ signal }) => api.request("update/status", updateStatusSchema, signal),
  // Polling owns freshness even when the workspace feed is unavailable.
  staleTime: Infinity,
  refetchOnReconnect: "always",
  refetchInterval: (query) => { const status = query.state.data;
    const phase = status?.kind === "managed" ? status.phase : undefined;
    const kind = phase?.kind;
    // Not read (the serve restarting in a switch, say): asked again soon, not at the next regular check.
    if (isSwitchingUpdate(kind) || Date.now() < followUntil || waiting > 0) return FOLLOW_MS;
    return kind === "attention" || kind === "preparing"
      || ((phase?.kind === "ready" || phase?.kind === "available") && phase.requiresNoRuns) || query.state.status === "error" ? ATTENTION_MS : CHECK_MS; },
  refetchIntervalInBackground: false,
});

/** Presses and the held page can read the status immediately, between automatic checks. */
const rereadStatus = () => queryClient.invalidateQueries({ queryKey: updateStatusQuery.queryKey });

/** Opening the Update settings refreshes the status and can show what it was last known to be meanwhile. */
export function useUpdateStatusRead() {
  return useQuery({ ...updateStatusQuery, refetchOnMount: "always" });
}

/**
 * The skills an update to the candidate offered replaces, by name, as its confirmation says them (the release decides
 * them from what it installed); null while none is offered, undefined while they are read.
 */
export function useUpdateTargets(candidateId: string | null): string[] | null | undefined {
  const root = useFrameSelector((data) => data?.info.root ?? null);
  const review = useQuery({ queryKey: ["update-review", root, candidateId] as const, enabled: !!candidateId,
    queryFn: () => readReview(candidateId!), staleTime: 60_000 });
  return review.isLoading ? undefined : review.data?.kind === "ready" ? review.data.skills : null;
}

export function useUpdateStatus(): UpdateStatus | undefined {
  return useQuery(updateStatusQuery).data;
}

export function useUpdatePresentation() {
  const status = useUpdateStatus();
  const reloadRequired = useUpdateLocal((local) => local.reloadRequired);
  const desktop = useDesktopUpdateState();
  return presentUpdates({ status, reloadRequired, desktop });
}

function createDesktopUpdateStore(updates: DesktopUpdatesBridge) {
  let state: DesktopUpdateState | null = null;
  const listeners = new Set<() => void>();
  let disconnect: () => void;

  function connect() {
    let active = true;
    const publish = (next: DesktopUpdateState) => {
      if (!active) return;
      state = next;
      for (const listener of listeners) listener();
    };
    const unsubscribe = updates.subscribe(publish);
    // The first push may arrive before the read, or before Electron promotes the
    // renderer to the connected workspace and allows its requests.
    void updates.read().then((initial) => { if (state === null) publish(initial); }, () => {});
    return () => {
      active = false;
      unsubscribe();
      state = null;
    };
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) disconnect = connect();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) disconnect();
      };
    },
  };
}

const desktopUpdateStores = new WeakMap<DesktopUpdatesBridge, ReturnType<typeof createDesktopUpdateStore>>();
const emptyDesktopUpdates = { getSnapshot: () => null, subscribe: () => () => {} };

function desktopUpdateStore(updates: DesktopUpdatesBridge | undefined) {
  if (!updates) return emptyDesktopUpdates;
  let store = desktopUpdateStores.get(updates);
  if (!store) {
    store = createDesktopUpdateStore(updates);
    desktopUpdateStores.set(updates, store);
  }
  return store;
}

export function useDesktopUpdateState(): DesktopUpdateState | null {
  const { subscribe, getSnapshot } = desktopUpdateStore(desktopShell()?.updates);
  return useSyncExternalStore(subscribe, getSnapshot, emptyDesktopUpdates.getSnapshot);
}

export const useDesktopUpdateBusy = create<boolean>(() => false);

async function sendDesktopUpdate(work: (updates: DesktopUpdatesBridge) => Promise<unknown>, about: string, text: () => string) {
  const updates = desktopShell()?.updates;
  if (!updates || useDesktopUpdateBusy.getState()) return;
  useDesktopUpdateBusy.setState(true);
  try {
    await work(updates);
  } catch (error) {
    notify.failure(error, { about, text: text(), detail: "" });
  } finally {
    useDesktopUpdateBusy.setState(false);
  }
}

export function setDesktopAutomaticUpdate(enabled: boolean) {
  return sendDesktopUpdate((updates) => updates.setAutomatic(enabled), "desktop update automatic",
    () => i18n.t("panels:update.automaticFailed"));
}

export function checkForDesktopUpdate() {
  return sendDesktopUpdate(async (updates) => {
    const { phase } = await updates.check();
    if (phase.kind === "failed" && phase.code === "network") throw new Error("Desktop update check could not reach the server");
  }, "desktop update check", () => i18n.t("panels:update.checkFailed"));
}

export function applyDesktopUpdate() {
  return sendDesktopUpdate((updates) => updates.applyNow(), "desktop update restart",
    () => i18n.t("panels:update.desktop.restartFailed"));
}

export function openDesktopUpdateDownload() {
  return sendDesktopUpdate((updates) => updates.openDownload(), "desktop update download",
    () => i18n.t("panels:update.desktop.downloadFailed"));
}

/** A switching server can temporarily disappear from the feed. */
export function useUpdateSwitching() {
  return useSyncExternalStore((changed) => queryClient.getQueryCache().subscribe(changed), () => {
    const status = queryClient.getQueryData(updateStatusQuery.queryKey);
    return status?.kind === "managed" && isSwitchingUpdate(status.phase.kind);
  });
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
export type Confirmation = { at: Place; version: string; runs: number; requiresNoRuns: boolean;
  skills: string[]; request: Resume };
/** What this screen has under way: the confirmation open, a press whose answer has not come, and automatic updates as chosen and not saved yet. */
type Local = { confirm: Confirmation | null; sending: boolean; automatic: boolean | null; reloadRequired: boolean };
export const useUpdateLocal = create<Local>(() => ({ confirm: null, sending: false, automatic: null, reloadRequired: false }));

/** The one sentence a refused press says (each a literal key, so the translations are kept by their extraction). */
const startFailed = () => i18n.t("panels:update.failed");
async function send(work: () => Promise<UpdateStatus | void>, about: string, failed: () => string = startFailed) {
  if (useUpdateLocal.getState().sending) return;
  useUpdateLocal.setState({ sending: true });
  // Followed closely from the press itself: the status may change before the answer comes (a switch restarts the serve).
  followUntil = Date.now() + AFTER_PRESS_MS;
  const at = placeHere();
  let refreshed = false;
  try {
    const status = await work();
    if (status) {
      // A poll may have started before the mutation committed.
      await queryClient.cancelQueries({ queryKey: updateStatusQuery.queryKey });
      if (stillAt(at)) {
        queryClient.setQueryData(updateStatusQuery.queryKey, status);
        refreshed = true;
      }
    }
  }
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
    if (!refreshed) await rereadStatus();
  }
}
async function confirmUpdate(body: Resume): Promise<void> {
  await api.request("update/confirm", updateOperationSchema, undefined, body, crypto.randomUUID(), workspaceWriteBasis());
}

type Shown = Pick<Confirmation, "runs" | "requiresNoRuns">;
async function begin(candidateId: string, shown: Shown, at = placeHere()) {
  const review = await readReview(candidateId);
  if (!stillAt(at)) throw moved();
  if (review.kind !== "ready" || review.candidateId !== candidateId) throw unavailable();
  const request = review.resume ?? { opId: crypto.randomUUID(), candidateId, reviewDigest: review.reviewDigest };
  if (!review.confirmationRequired) return confirmUpdate(request);
  useUpdateLocal.setState({ confirm: { at, version: review.version, ...shown, skills: review.skills, request } });
}

const readUpdatedStatus = (path: "automatic" | "check", body: object, deadlineMs?: number) =>
  api.request(`update/${path}`, updateStatusSchema, undefined, body, crypto.randomUUID(), workspaceWriteBasis(), false, deadlineMs);

/**
 * Automatic updates on or off. The choice is shown from the press on and saved once it can be: after a connection being
 * opened, and after another press's answer. One made meanwhile takes its place, or follows the one on its way.
 */
export async function setAutomaticUpdate(enabled: boolean) {
  const chosen = () => useUpdateLocal.getState().automatic;
  const waits = chosen() !== null;
  useUpdateLocal.setState({ automatic: enabled });
  if (waits) return;
  const at = placeHere();
  // A reload would drop the choice still waiting.
  useReloadHolds.getState().hold("automatic-update", true);
  try {
    let sent: boolean | null = null;
    while (chosen() !== sent) {
      await waitToSend();
      while (useUpdateLocal.getState().sending) await waitUntil(() => !useUpdateLocal.getState().sending, useUpdateLocal.subscribe);
      await send(async () => {
        if (!stillAt(at)) throw moved();
        sent = chosen();
        return readUpdatedStatus("automatic", { enabled: sent! });
      }, "update automatic", () => i18n.t("panels:update.automaticFailed"));
      if (!stillAt(at)) return;
    }
  } finally {
    useUpdateLocal.setState({ automatic: null });
    useReloadHolds.getState().hold("automatic-update", false);
  }
}

export function checkForUpdate() {
  return send(() => readUpdatedStatus("check", {}, 60_000), "update check", () => i18n.t("panels:update.checkFailed"));
}

export function pressUpdate(status: Extract<UpdatePhase, { kind: "available" | "ready" }>) {
  return send(() => begin(status.candidateId, status), "update start");
}

/** Try a failed update again, reusing its confirmed operation when the review allows it. */
export function retryUpdate(status: Extract<UpdatePhase, { kind: "failed" }>) {
  return send(() => begin(status.candidateId, { runs: status.runConflict?.runs ?? 0, requiresNoRuns: !!status.runConflict }), "update start");
}

export function approveStart(c: Confirmation) {
  useUpdateLocal.setState({ confirm: null });
  return send(async () => {
    if (!stillAt(c.at)) throw moved();
    await confirmUpdate(c.request);
  }, "update start");
}
/**
 * An update that needs attention goes on with the same operation, as the release's review resumes it (its three values
 * as they were). When the review names no such operation, it cannot go on from here: said so, nothing sent.
 */
export function continueUpdate(status: Extract<UpdatePhase, { kind: "attention" }>) {
  return send(async () => {
    const at = placeHere();
    const review = await readReview();
    if (!stillAt(at)) throw moved();
    if (review.kind !== "ready" || !review.resume || review.resume.opId !== status.opId) throw unavailable();
    await confirmUpdate(review.resume);
  }, "update continue", () => i18n.t("panels:update.continueFailed"));
}

export const releaseNotesUrl = releaseTagUrl;

const documentBuild = () => document.querySelector<HTMLMetaElement>(`meta[name="${WEB_BUILD_META}"]`)?.content || null;
const completionNotices = new Map<string, DeviceValue<string>>();

/** Announce the last successful operation once per workspace, on the matching document. */
export function useUpdateCompletion(root: string | null, status: UpdateStatus | undefined) {
  const completion = status?.kind === "managed" ? status.completion : null;
  useEffect(() => {
    if (!root || !completion) return;
    const build = documentBuild();
    if (build ? build !== completion.webBuild : completion.version !== APP_VERSION || completion.webBuild !== null) return;
    const key = `alpacawork.update-completion.${root}` as const;
    const lifetime = new AbortController();
    const announce = () => {
      if (document.hidden || lifetime.signal.aborted) return;
      let notified = completionNotices.get(key);
      if (!notified) {
        notified = deviceValue(key, { read: String, write: String }, "");
        completionNotices.set(key, notified);
      }
      if (notified.get() === completion.opId) return;
      notified.set(completion.opId);
      notify.info(i18n.t("panels:update.completed", { version: completion.version }), {
        detail: createElement("span", null,
          createElement("a", { href: releaseNotesUrl(completion.version), target: "_blank", rel: "noreferrer" }, i18n.t("panels:update.notes")),
          completion.requiresNoRuns ? ` ${i18n.t("panels:update.resumeHint")}` : null),
      });
    };
    const showWhenVisible = () => {
      if (document.hidden) return;
      // Several tabs can become ready to announce the same completion together.
      if (navigator.locks) {
        void navigator.locks.request(key, { signal: lifetime.signal }, announce).catch((error: unknown) => {
          if (!lifetime.signal.aborted) recordFailure(error, "announce update completion");
        });
      } else announce();
    };
    showWhenVisible();
    document.addEventListener("visibilitychange", showWhenVisible);
    return () => {
      lifetime.abort();
      document.removeEventListener("visibilitychange", showWhenVisible);
    };
  }, [root, completion]);
}

/**
 * The page and the live feed name the browser build they serve. That also catches a CLI deployment whose package
 * version is unchanged. A development page has no packaged build identity, so it uses the update status instead.
 */
export function useReloadWhenUpdated({ serverBuild, status, incompatible, held }: {
  serverBuild: string | null; status: UpdateStatus | undefined; incompatible: boolean; held: boolean;
}) {
  useHoldRecentInput();
  const [pageBuild] = useState(documentBuild);
  const [reloading, setReloading] = useState(false);
  const [manualTarget, setManualTarget] = useState<string | null>(null);
  const editing = useReloadHolds((state) => state.holds.size > 0);
  const draftUnavailable = useDraftStore((state) => state.unavailable);
  const draftAtRisk = useDraftStore(hasVolatileDrafts);
  const loaded = pageBuild ? `build:${pageBuild}` : `version:${APP_VERSION}`;
  const completion = status?.kind === "managed" ? status.completion : null;
  const liveBuild = serverBuild ?? completion?.webBuild;
  const nextBuild = pageBuild && liveBuild && liveBuild !== pageBuild ? liveBuild : null;
  const target = nextBuild ? `build:${nextBuild}` : !pageBuild && completion && completion.version !== APP_VERSION
    ? `version:${completion.version}` : incompatible ? "unknown" : null;
  const reloadRequired = !!target && !reloading && !held;
  useLayoutEffect(() => {
    useUpdateLocal.setState({ reloadRequired });
    return () => useUpdateLocal.setState({ reloadRequired: false });
  }, [reloadRequired]);

  useEffect(() => {
    // A matching document proves the reload worked and re-arms this target for a future switch back to it.
    try { sessionStorage.removeItem(reloadKey(loaded)); }
    catch { /* The tab cannot reserve a reload either. */ }
  }, [loaded]);
  useEffect(() => {
    if (!target || reloading || held || hasWorkAtRisk() || manualTarget === target) return;
    if (!draftUnavailable && reloadForVersion(target)) {
      setReloading(true);
      return;
    }
    if (!nextBuild || draftUnavailable) {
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
    if (!reloadRequired || incompatible || (manualTarget !== target && !editing && !draftAtRisk)) return;
    const id = "browser-reload-required";
    notify.info(i18n.t("panels:workspaceStop.updated"), {
      id, kept: true,
      detail: i18n.t("panels:workspaceStop.reloadHint"),
      action: { label: i18n.t("panels:update.reload"), run: () => reloadByRequest() },
    });
    return () => notify.dismiss(id);
  }, [target, manualTarget, incompatible, reloadRequired, editing, draftAtRisk, pageBuild, serverBuild]);
  return reloading;
}

/** Every reload button lets the person protect work that became unsaved after the button appeared. */
export function reloadByRequest(reload: () => void = () => location.reload()): void {
  if (hasWorkAtRisk() && !window.confirm(i18n.t("panels:workspaceStop.reloadDiscard"))) return;
  reload();
}

export function desktopWorkAtRisk(action: DesktopLeave): boolean {
  return hasWorkAtRisk() || (action === "switch" && hasOriginBoundInput());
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
