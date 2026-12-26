import { serverReadFacts, readScope } from './read-model';
import { useEffect, useState } from "react";
import { onlineManager, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchEventSource } from "@microsoft/fetch-event-source";
import { INDEX_HEARTBEAT_MS, WEB_BUILD_HEADER, projectedIndexSchema, indexPatchSchema, type ProjectedIndexDTO } from "@alpacawork/contract/control";
import { CHANGES_EVENT, type ChangesEventData, MODEL_LISTS_CHANGED_EVENT, MODEL_LIST_UPDATES_HEADER, DESKTOP_PUSH_EVENT, DESKTOP_PUSH_HEADER, DESKTOP_PUSH_OPENED_AT_HEADER, pushPayloadSchema } from "@alpacawork/contract";
import { desktopShell } from "@/lib/desktop-shell";
import { recordFailure } from "@/lib/notify";
import { i18n } from "@alpacawork/i18n";
import { ApiError } from "./client";
import { PROBLEM_RULE } from "@alpacawork/core/codes";
import { problemSchema } from "@alpacawork/contract/problem";
import { agentProfilesFor, agentProfilesKey, changeDetailKey, changeExclusionsKey, changeFilesKey, changeGroupsKey, changeHistoryKey, discardReadResources, indexKey, onReadEvent, readScopeEpoch, recoverReads, receivePatch, receiveStreamIndex, recheckShownReads, resources } from "./resources";
import { applyConnection, onBackInReach, useConnection } from "./connection";
import { receiveServerFacts } from "../state/read-store";
import { later } from "@/lib/later";

/**
 * `connecting`: a subscription is being opened (with or without a held index). `reconnecting`: the last one failed
 * and the next is waiting its turn. `stopped`: retrying cannot help, so none is tried until asked. `failures` counts
 * the tries that failed since the feed was last live or this foreground visit began. Manual retries within a visit
 * retain failures; failures from a suspended page do not certify the current connection.
 */
export type Connection = {
  state: "connecting" | "live" | "reconnecting" | "stopped";
  message: () => string;
  failures: number;
};
/** What is read again for each thing the server says changed of the change history. */
const CHANGES_READ: Record<ChangesEventData, readonly (readonly string[])[]> = {
  entries: [changeHistoryKey, changeDetailKey, changeFilesKey], read: [changeHistoryKey], groups: [changeGroupsKey],
  exclusions: [changeExclusionsKey, changeHistoryKey, changeFilesKey],
};

const liveMessage = () => i18n.t("workspace.live");
const retryDelays = [1000, 2000, 4000, 8000, 15000];
/**
 * The server writes an idle heartbeat at the shared interval. Two missed beats mean the stream is dead though
 * nothing closed it (a phone's sleep, a changed network, a proxy holding the old connection): subscribe again.
 */
export const SILENT_STREAM_MS = INDEX_HEARTBEAT_MS * 2;
/**
 * A try with no answer yet counts as a failed one for each of these it waits, and is left to get its answer: a server
 * reading a large root answers late, and another try would only ask it to read again.
 */
export const UNANSWERED_TRY_MS = INDEX_HEARTBEAT_MS;
/** A patch that does not follow the held index: subscribe again for the whole index. */
class Gap extends Error {}
class UnreadableEvent extends ApiError {
  constructor(message: () => string) { super(message, "invalid_response"); }
}
/** How long a refresh waits for the whole index before it says it did not come (the offline mark says why). */
const REFRESH_LIMIT_MS = 10_000;
export function useWorkspace() {
  const queryClient = useQueryClient();
  const [attempt, setAttempt] = useState(0);
  const [serverBuild, setServerBuild] = useState<string | null>(null);
  const setConnection = (next: Omit<Connection, "failures">) => {
    if (next.state === "live" && !onlineManager.isOnline()) return;
    applyConnection((was) => ({ ...next, failures: next.state === "live" ? 0 : was.failures }));
  };
  const failed = () => applyConnection((was) => ({ failures: was.failures + 1 }));
  const query = useQuery({ ...resources.index(), enabled: false });
  useEffect(() => {
    const controller = new AbortController();
    // Offers arriving from the feed must still be current when a form is first opened.
    queryClient.setQueryDefaults(agentProfilesKey, { gcTime: Infinity });
    // TanStack owns native events. Its default is online until the first event;
    // seed an already-offline visit before accepting any stream receipt.
    if (navigator.onLine === false) onlineManager.setOnline(false);
    if (!queryClient.getQueryData(indexKey)) useConnection.setState({ lastReceivedAt: undefined });
    let failures = 0;
    // Generation lifecycle shared with resources.ts: once HTTP switches workspace generation, this connection is retired immediately.
    let retired = false;
    let applyingStream = false;
    let connEpoch = readScopeEpoch(queryClient);
    // When the open stream last carried anything, heartbeats included; null while no stream is open.
    let heardAt: number | null = null;
    const silent = () => heardAt !== null && Date.now() - heardAt >= SILENT_STREAM_MS;
    // When the try waiting for its answer began, and how many of its waits are counted; null while none waits.
    let askedAt: number | null = null;
    let unanswered = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const retry = (error: unknown) => {
      heardAt = null;
      if (error instanceof Gap) throw error;
      // An unreadable event says nothing about the build named by the accepted connection headers.
      if (!controller.signal.aborted && !(error instanceof UnreadableEvent)) setServerBuild(null);
      if (
        controller.signal.aborted ||
        (error instanceof ApiError &&
          (error.code === "forbidden" || error.code === "invalid_response"))
      )
        throw error;
      const delay = retryDelays[failures++] ?? 30000;
      // Said in a task of its own, which a page being left (a reload or a closed tab cuts its stream) never runs: the
      // page about to be thrown away is not drawn again for it.
      later(() => {
        if (controller.signal.aborted) return;
        failed();
        setConnection({
          state: "reconnecting",
          message: () => i18n.t("workspace.reconnecting", { count: delay / 1000 }),
        });
      });
      return delay;
    };
    const invalid = () => new UnreadableEvent(() => i18n.t("workspace.invalidResponse"));
    /**
     * What follows from a receipt draws at once wherever it is read (useSyncExternalStore), and a key cannot interrupt
     * that (https://react.dev/reference/react/useSyncExternalStore): each part goes in a task of its own, after any key
     * waiting. Receipts that come together share them.
     */
    let following = false;
    const followReceipt = (at: number) => {
      if (following) return;
      following = true;
      later(() => {
        following = false;
        const server = serverReadFacts(queryClient);
        if (server) receiveServerFacts(server);
        later(() => useConnection.setState({ lastReceivedAt: at }));
      });
    };
    /**
     * An `index` event replaces the index; a `patch` follows the one before it, key by key. A patch that
     * does not follow (a gap the server would not send) reconnects for the whole index.
     */
    const accept = (event: string, value: unknown): boolean => {
      if (controller.signal.aborted || retired || !onlineManager.isOnline()) return false;
      let index: ProjectedIndexDTO | null;
      if (event === "index") {
        const parsed = projectedIndexSchema.safeParse(value);
        if (!parsed.success) throw invalid();
        applyingStream = true;
        try {
          index = receiveStreamIndex(queryClient, parsed.data, connEpoch);
        } finally {
          applyingStream = false;
        }
        if (!index) {
          retired = true;
          reconnect();
          return false;
        }
        connEpoch = readScopeEpoch(queryClient);
        queryClient.setQueryData(agentProfilesFor(index.root), null);
        useConnection.setState((was) => ({ wholes: was.wholes + 1 }));
      } else {
        const parsed = indexPatchSchema.safeParse(value);
        if (!parsed.success) throw invalid();
        if (connEpoch !== readScopeEpoch(queryClient)) {
          retired = true;
          reconnect();
          return false;
        }
        index = receivePatch(queryClient, parsed.data);
        if (!index) throw new Gap();
        if (parsed.data.meta.profiles) queryClient.setQueryData(agentProfilesFor(index.root), null);
      }
      failures = 0;
      followReceipt(Date.now());
      return true;
    };
    setServerBuild(null);
    setConnection({ state: "connecting", message: () => i18n.t("workspace.connecting") });
    async function run() {
      const notifications = desktopShell()?.notifications;
      await fetchEventSource("/api/events", {
        signal: controller.signal,
        headers: {
          [MODEL_LIST_UPDATES_HEADER]: "1",
          ...(notifications ? {
            [DESKTOP_PUSH_HEADER]: notifications.token,
            [DESKTOP_PUSH_OPENED_AT_HEADER]: String(notifications.openedAt),
          } : {}),
        },
        openWhenHidden: true,
        // The library reads comments without telling; count every chunk the stream carries as heard.
        async fetch(input, init) {
          askedAt = Date.now();
          unanswered = 0;
          connEpoch = readScopeEpoch(queryClient);
          let response: Response;
          try { response = await fetch(input, init); } finally { askedAt = null; }
          if (!response.ok || !response.body) return response;
          heardAt = Date.now();
          const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, stream) { heardAt = Date.now(); stream.enqueue(chunk); },
          }));
          return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
        },
        async onopen(response) {
          if (controller.signal.aborted || !onlineManager.isOnline()) return;
          if (!response.ok) {
            const problem = problemSchema.safeParse(await response.clone().json().catch(() => null));
            const code = problem.success ? problem.data.error.code : response.status === 403 ? "forbidden" : "http_error";
            const retry = problem.success ? problem.data.error.retry : code === "forbidden" ? PROBLEM_RULE.forbidden.retry : "check";
            throw new ApiError(() => i18n.t("workspace.streamUnavailable"), code, retry);
          }
          if (
            !response.headers
              .get("content-type")
              ?.startsWith("text/event-stream")
          )
            throw new ApiError(() => i18n.t("workspace.invalidStream"), "invalid_response");
          setServerBuild(response.headers.get(WEB_BUILD_HEADER));
          // What changed while nothing was listening was told to nobody.
          for (const queryKey of [changeGroupsKey, changeExclusionsKey, changeHistoryKey, changeDetailKey, changeFilesKey]) void queryClient.invalidateQueries({ queryKey });
        },
        onmessage(event) {
          if (controller.signal.aborted || retired || !onlineManager.isOnline()) return;
          if (event.event === DESKTOP_PUSH_EVENT && notifications) {
            try {
              const payload = pushPayloadSchema.parse(JSON.parse(event.data));
              void notifications.show(payload).catch(error => recordFailure(error, "desktop notification"));
            } catch (error) {
              recordFailure(error, "desktop notification payload");
            }
            return;
          }
          if (event.event === MODEL_LISTS_CHANGED_EVENT) {
            const index = queryClient.getQueryData<ProjectedIndexDTO>(indexKey);
            if (index && connEpoch === readScopeEpoch(queryClient)) {
              const profiles = projectedIndexSchema.shape.profiles.parse(JSON.parse(event.data));
              queryClient.setQueryData(agentProfilesFor(index.root), profiles);
              void queryClient.invalidateQueries({ queryKey: resources.serverSettings(index.root).queryKey, exact: true });
            }
            return;
          }
          if (event.event === CHANGES_EVENT) {
            for (const queryKey of CHANGES_READ[event.data as ChangesEventData]) void queryClient.invalidateQueries({ queryKey });
            return;
          }
          if (event.event !== "index" && event.event !== "patch") return;
          let accepted = false;
          try {
            accepted = accept(event.event, JSON.parse(event.data));
          } catch (error) {
            throw error instanceof ApiError || error instanceof Gap
              ? error
              : new UnreadableEvent(() => i18n.t("workspace.unreadableUpdate"));
          }
          if (accepted && !controller.signal.aborted && !retired) {
            setConnection({
              state: "live",
              message: liveMessage,
            });
          }
        },
        onclose() {
          throw new ApiError(() => i18n.t("workspace.streamClosed"));
        },
        onerror: retry,
      });
    }
    async function connect() {
      try {
        await run();
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof Gap) { void connect(); return; }
        try {
          retryTimer = setTimeout(() => void connect(), retry(error));
        } catch {
          if (error instanceof ApiError && error.code === "forbidden") discardReadResources(queryClient);
          setConnection({
            state: "stopped",
            message: () =>
              error instanceof ApiError
                ? error.displayMessage
                : i18n.t("workspace.connectionFailed"),
          });
        }
      }
    }
    const reconnect = () => {
      if (!controller.signal.aborted) {
        // Cancel the old subscription/timer before starting another bootstrap.
        controller.abort();
        clearTimeout(retryTimer);
        setAttempt((value) => value + 1);
      }
    };
    // If HTTP /api/workspace/live confirms a switch to a new workspace generation, retire this pre-switch SSE
    // connection immediately so held events from the old generation cannot overwrite the new generation.
    const stopScope = onReadEvent(queryClient, (event) => {
      if (event.kind === "live" && event.scopeChanged && !applyingStream) {
        retired = true;
        reconnect();
      }
    });
    // Every foreground visit checks the current connection. Publish the new observation synchronously, before any
    // queued old callback or display timer can classify this visit using a suspended stream's failures.
    const onVisible = () => {
      if (document.visibilityState === "hidden") return;
      // An online event may already have scheduled the next subscription. Retiring that transport must not retire
      // this page's foreground observation too: its fresh failures/native sample are needed in either event order.
      reconnect();
      // A return is a new visit: what was read before it, even while the feed stayed live, cannot stand as its latest.
      applyConnection({ state: "connecting", message: () => i18n.t("workspace.connecting"), failures: 0, leftLiveAt: Date.now() });
      onlineManager.setOnline(navigator.onLine !== false);
      // What is open on screen was read against the list this page kept; that list cannot be called the latest until
      // the new subscription is live, so it is read again now instead of waiting for the next index.
      recheckShownReads(queryClient);
    };
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) onVisible(); };
    document.addEventListener("visibilitychange", onVisible);
    document.addEventListener("resume", onVisible);
    window.addEventListener("pageshow", onPageShow);
    const onOnline = () => { if (onlineManager.isOnline()) reconnect(); };
    const stopOnline = onlineManager.subscribe((online) => {
      if (online) onOnline();
      else {
        // Explicit offline invalidates this subscription immediately, including
        // an open/delta callback already queued by the old stream.
        setConnection({ state: "reconnecting", message: () => i18n.t("workspace.networkError") });
        reconnect();
      }
    });
    window.addEventListener("online", onOnline);
    // A silent stream is noticed here, and at once when the page is shown again (a hidden page's timers are slowed).
    // Here its silence is a failed try, and so is each `UNANSWERED_TRY_MS` a try waits; an aborted feed waits for its
    // successor.
    const watch = setInterval(() => {
      if (controller.signal.aborted) return;
      if (silent()) { failed(); reconnect(); }
      else if (askedAt !== null && Date.now() - askedAt >= (unanswered + 1) * UNANSWERED_TRY_MS) { unanswered++; failed(); }
    }, UNANSWERED_TRY_MS / 2);
    if (onlineManager.isOnline()) void connect();
    else setConnection({ state: "reconnecting", message: () => i18n.t("workspace.networkError") });
    return () => {
      controller.abort();
      setConnection({ state: "connecting", message: () => i18n.t("workspace.connecting") });
      clearTimeout(retryTimer);
      clearInterval(watch);
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("resume", onVisible);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", onOnline);
      stopOnline();
      stopScope();
    };
  }, [attempt, queryClient]);
  useEffect(() => {
    // A refresh waits for the new subscription's full index and the reads already on screen. It is for a stream that may have
    // gone quiet (a phone's sleep, a changed network) and for being sure; it ends when both are in, or says it failed.
    const refresh = () => {
      const before = useConnection.getState().wholes;
      const index = new Promise<boolean>((resolve) => {
        const done = (ok: boolean) => { stop(); clearTimeout(limit); resolve(ok); };
        const stop = useConnection.subscribe((state) => {
          if (state.wholes > before) done(true);
          else if (state.state === "reconnecting" || state.state === "stopped") done(false);
        });
        const limit = setTimeout(() => done(false), REFRESH_LIMIT_MS);
      });
      setAttempt((value) => value + 1);
      const shown = (readScope(queryClient)?.anchored === false ? recoverReads(queryClient) : queryClient.refetchQueries({ type: "active" }, { throwOnError: true })).then(() => true, () => false);
      return Promise.all([index, shown]).then(([one, other]) => one && other);
    };
    useConnection.setState({ reconnect: () => setAttempt((value) => value + 1), refresh });
  }, [queryClient]);
  useEffect(() => {
    // The feed is live again after a visit or an outage: what was held or read in vain meanwhile is read now.
    return onBackInReach(() => { void recoverReads(queryClient).catch(() => {}); });
  }, [queryClient]);
  useEffect(() => {
    // A read scope cut while the feed stays live (a held read let go, a checkpoint handed over) is read again here:
    // the list goes on by patches, but no server fact is current until the index is read again, so the reader would
    // keep drawing the view it had (a Run that ended still at work). A patch can overtake a read and leave the scope
    // cut, so it is read again after the feed's own retry delays for as long as the scope stays cut and the feed live.
    let stopped = false, reading = false, tries = 0, session: object | undefined, era = -1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      timer = undefined; reading = true;
      void recoverReads(queryClient).catch(() => {}).finally(() => { reading = false; anchor(); });
    };
    const anchor = () => {
      const scope = readScope(queryClient);
      if (stopped || reading || scope?.anchored !== false || useConnection.getState().state !== "live") return;
      // A new cut is read at once, whatever wait an earlier one left. A new server generation starts its eras again,
      // so a cut is known by both.
      if (scope.session !== session || scope.era !== era) { session = scope.session; era = scope.era; tries = 0; clearTimeout(timer); timer = undefined; }
      if (timer) return;
      if (tries === 0) read();
      else timer = setTimeout(read, retryDelays[tries - 1] ?? 30000);
      tries++;
    };
    const stopReads = queryClient.getQueryCache().subscribe((event) => { if (event.query.queryKey[0] === "index") anchor(); });
    const stopConnection = useConnection.subscribe(anchor);
    return () => { stopped = true; clearTimeout(timer); stopReads(); stopConnection(); };
  }, [queryClient]);
  return {
    ...query,
    serverBuild,
    reconnect: () => setAttempt((value) => value + 1),
  };
}
