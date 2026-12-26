import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { assessRead, registerAnalysisRecovery } from "@/data/resources";
import { readQuery } from "@/data/read-model";
import { useWorkspaceStore } from "@/data/workspace-store";
import type { AnalysisDetailProps } from "./DetailFigures";
import { FRESH_AFTER_MS } from "./today";

/**
 * Proximity layers start fetching as they approach the viewport. Open details and panels register their own reads.
 * Only visible reads refetch after a workspace revision. The read model leaves other results stale until they
 * return to view. After a hidden tab becomes visible, recovery checks for stale or failed visible reads.
 */
type LiveController = {
  register(keys: readonly QueryKey[]): () => void;
  refreshVisible(): Promise<void>;
  refreshAfterRebuild(): Promise<void>;
  scheduleRefresh(): void;
  pauseRefresh(): void;
  watchSettled(): () => void;
};

const LiveContext = createContext<LiveController | null>(null);
export const AnalysisReadVisibility = createContext(true);
/**
 * The project and days chosen now, for a part that reads by itself inside one that stands as it was drawn until its
 * answers come (`ReadPart`, `ReadTogether`): its own read begins with theirs, not once they are drawn.
 */
export const ChosenPlace = createContext<Pick<AnalysisDetailProps, "project" | "span"> | null>(null);
export function useChosenPlace() {
  const place = useContext(ChosenPlace);
  if (!place) throw new Error("The analysis has no chosen place here");
  return place;
}
const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

function createController(client: QueryClient): LiveController {
  const reads = new Set<readonly QueryKey[]>();
  const pending = new Set<string>();
  const cache = client.getQueryCache();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const visibleQueries = () => new Set([...reads].flatMap(keys => keys.flatMap(key => readQuery(client, key) ?? [])));
  const refresh = (query: NonNullable<ReturnType<typeof readQuery>>) => {
    if (hidden()) return;
    if (query.state.fetchStatus !== "idle") {
      pending.add(query.queryHash);
      return query.promise?.catch(() => {});
    }
    const { data, status, isInvalidated } = query.state;
    if (data !== undefined && !isInvalidated && status !== "error" && !assessRead(client, query).needsRead) return;
    return query.fetch(undefined, { cancelRefetch: false }).catch(() => {});
  };
  const pauseRefresh = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  };
  const refreshVisible = async () => {
    pauseRefresh();
    await Promise.all([...visibleQueries()].map(refresh));
  };
  return {
    refreshVisible,
    async refreshAfterRebuild() {
      pauseRefresh();
      const queries = cache.findAll({ queryKey: ["analysis-view"] });
      // Old reads (including proximity prefetches) cannot certify a result after the rebuild.
      await Promise.all(queries.map(query => query.cancel({ revert: true })));
      for (const query of queries) query.invalidate();
      await refreshVisible();
    },
    pauseRefresh,
    scheduleRefresh() {
      if (!hidden() && timer === undefined) timer = setTimeout(() => void refreshVisible(), FRESH_AFTER_MS);
    },
    register(keys) {
      reads.add(keys);
      // Asked once this commit's effects are done: an answer kept from an earlier visit has no way to be read again
      // until the screen that shows it has subscribed, which is after this.
      queueMicrotask(() => {
        if (timer !== undefined || !reads.has(keys)) return;
        for (const key of keys) {
          const query = readQuery(client, key);
          if (query) refresh(query);
        }
      });
      return () => { reads.delete(keys); };
    },
    watchSettled() {
      let disposed = false;
      const unsubscribe = cache.subscribe(event => {
        const { query } = event;
        if (event.type === "removed") pending.delete(query.queryHash);
        if (event.type !== "updated" || query.state.fetchStatus !== "idle" || !pending.delete(query.queryHash)) return;
        if (event.action.type !== "success" || event.action.manual) return;
        // QueryCache publishes success before the read model records the acquisition proof.
        queueMicrotask(() => {
          if (!disposed && timer === undefined && visibleQueries().has(query)) refresh(query);
        });
      });
      return () => { disposed = true; unsubscribe(); pending.clear(); };
    },
  };
}

/** The one owner of analysis visibility, revision coalescing, and refetch of visible layers. */
export function AnalysisLiveProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const workspace = useWorkspaceStore();
  const controller = useMemo(() => createController(client), [client]);
  useEffect(() => {
    const unwatch = controller.watchSettled();
    const unsubscribe = workspace.subscribe((next, before) => {
      if (next.info.rev !== before.info.rev) controller.scheduleRefresh();
    });
    // The feed reconnects on return. Wait for the restored read scope before assessing the analysis.
    const stopRecovery = registerAnalysisRecovery(client, controller.refreshVisible);
    const onVisibility = () => { if (hidden()) controller.pauseRefresh(); };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    return () => {
      unsubscribe();
      unwatch();
      stopRecovery();
      controller.pauseRefresh();
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [client, controller, workspace]);
  // React 19 reads the context as a provider; the value stays one stable controller.
  return <LiveContext value={controller}>{children}</LiveContext>;
}

export function useAnalysisLive(): LiveController {
  const controller = useContext(LiveContext);
  if (!controller) throw new Error("AnalysisLiveProvider is required for analysis live reads");
  return controller;
}

/**
 * Reads a range when its layer is near the viewport, or at once when `eager` (it stands on the first screen). Cached answers remain available when it leaves.
 * Revision refresh follows the actual viewport.
 */
export function useAnalysisLayer(root: HTMLElement | null, keys: readonly QueryKey[], eager = false) {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const supported = typeof IntersectionObserver !== "undefined";
  const [near, setNear] = useState(false);
  const [visible, setVisible] = useState(() => eager || !supported);
  useEffect(() => {
    if (!supported || !node || !root || eager) return;
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      if (entry) setNear(entry.isIntersecting);
    }, { root, rootMargin: "80px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [supported, eager, node, root]);
  useEffect(() => {
    if (!supported || !node || !root) return;
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      if (entry) setVisible(entry.isIntersecting);
    }, { root, rootMargin: "0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [supported, node, root]);
  const showing = useContext(AnalysisReadVisibility);
  const canRead = eager || !supported || (!!root && (near || visible));
  useAnalysisLiveReads(showing && canRead && visible, keys);
  // Proximity starts the first read. The controller decides when to refresh a held value.
  return { ref: setNode, readOptions: { enabled: canRead, staleTime: "static" as const }, visible };
}

function useAnalysisLiveReads(visible: boolean, keys: readonly QueryKey[]) {
  const controller = useAnalysisLive();
  const keyRef = useRef(keys);
  keyRef.current = keys;
  const keyText = JSON.stringify(keys);
  useEffect(() => {
    if (visible) return controller.register(keyRef.current);
  }, [controller, visible, keyText]);
}

export function useAnalysisReadOptions(key: QueryKey, enabled = true) {
  const canRead = useContext(AnalysisReadVisibility) && enabled;
  useAnalysisLiveReads(canRead, [key]);
  return { enabled: canRead, staleTime: "static" as const };
}
