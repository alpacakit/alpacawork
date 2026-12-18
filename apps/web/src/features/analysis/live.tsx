import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { assessRead, registerAnalysisRecovery } from "@/data/resources";
import { readQuery } from "@/data/read-model";
import { useWorkspaceStore } from "@/data/workspace-store";
import { FRESH_AFTER_MS } from "./today";

/**
 * The four proximity layers of the integrated analysis screen, plus the two on-demand panels. A layer is fetched only
 * after it first comes near the viewport; only layers currently visible (or panels open) refetch when the workspace
 * revision moves. A layer that has scrolled out is left stale by `resources.ts` (`read.invalidate()`) and refreshed
 * when it comes back into view. While the tab is hidden no automatic refresh runs; becoming visible refreshes only the
 * stale or failed visible reads once.
 */
export const PROXIMITY_LAYERS = ["core", "rework", "process", "operations"] as const;
export const PANEL_LAYERS = ["check", "drilldown"] as const;
export type ProximityLayer = typeof PROXIMITY_LAYERS[number];
export type PanelLayer = typeof PANEL_LAYERS[number];
export type AnalysisLiveLayer = ProximityLayer | PanelLayer;

type LayerState = { visible: boolean; keys: readonly QueryKey[] };
type LiveController = {
  register(layer: AnalysisLiveLayer, state: LayerState): () => void;
  legacy(active: boolean): () => void;
  refreshVisible(): Promise<void>;
  watchSettled(): () => void;
};

const LiveContext = createContext<LiveController | null>(null);
const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

function createController(client: QueryClient): LiveController {
  const layers = new Map<AnalysisLiveLayer, LayerState>();
  const pending = new Set<string>();
  let legacyCount = 0;
  const cache = client.getQueryCache();
  const visibleQueries = () => {
    const queries = new Set([...layers.values()].filter(state => state.visible)
      .flatMap(state => state.keys.flatMap(key => readQuery(client, key) ?? [])));
    if (legacyCount > 0) {
      for (const query of cache.findAll({ type: "active", queryKey: ["analysis-view"] })) queries.add(query);
    }
    return queries;
  };
  const refresh = (query: NonNullable<ReturnType<typeof readQuery>>) => {
    if (hidden()) return;
    if (query.state.fetchStatus !== "idle") {
      pending.add(query.queryHash);
      return query.promise?.catch(() => {});
    }
    const { data, status, isInvalidated } = query.state;
    if (status !== "error" && (data === undefined || (!isInvalidated && !assessRead(client, query).needsRead))) return;
    return query.fetch(undefined, { cancelRefetch: false }).catch(() => {});
  };
  return {
    register(layer, state) {
      layers.set(layer, state);
      if (state.visible) for (const key of state.keys) {
        const query = readQuery(client, key);
        if (query) refresh(query);
      }
      return () => { if (layers.get(layer) === state) layers.delete(layer); };
    },
    legacy(active) {
      if (active) legacyCount++;
      return () => { if (active) legacyCount--; };
    },
    async refreshVisible() {
      await Promise.all([...visibleQueries()].map(refresh));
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
          if (!disposed && visibleQueries().has(query)) refresh(query);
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
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unwatch = controller.watchSettled();
    const stopTimer = () => { if (timer !== undefined) { clearTimeout(timer); timer = undefined; } };
    const unsubscribe = workspace.subscribe((next, before) => {
      if (next.info.rev === before.info.rev) return;
      if (hidden() || timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (hidden()) return;
        void controller.refreshVisible();
      }, FRESH_AFTER_MS);
    });
    // The feed reconnects on return. Wait for the restored read scope before assessing the analysis.
    const stopRecovery = registerAnalysisRecovery(client, () => {
      stopTimer();
      return controller.refreshVisible();
    });
    const onVisibility = () => { if (hidden()) stopTimer(); };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    return () => {
      unsubscribe();
      unwatch();
      stopRecovery();
      stopTimer();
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
 * Observes one proximity layer in the analysis scroll root. `near` latches true the first time the layer comes near
 * the screen (within half a screen) and never turns false; `visible` follows whether it currently intersects the
 * viewport. Where IntersectionObserver is unavailable both are true at once.
 */
export function useAnalysisLayer(layer: ProximityLayer, root: HTMLElement | null, keys: readonly QueryKey[]) {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const supported = typeof IntersectionObserver !== "undefined";
  const [near, setNear] = useState(() => layer === "core" || !supported);
  const [visible, setVisible] = useState(() => layer === "core" || !supported);
  useEffect(() => {
    if (!supported || !node || !root || layer === "core" || near) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setNear(true);
    }, { root, rootMargin: "50% 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [supported, layer, node, root, near]);
  useEffect(() => {
    if (!supported || !node || !root) return;
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      if (entry) setVisible(entry.isIntersecting);
    }, { root, rootMargin: "0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [supported, node, root]);
  useAnalysisLiveReads(layer, near && visible, near ? keys : []);
  return { ref: setNode, near, visible };
}

export function useAnalysisLiveReads(layer: AnalysisLiveLayer, visible: boolean, keys: readonly QueryKey[]) {
  const controller = useAnalysisLive();
  const keyRef = useRef(keys);
  keyRef.current = keys;
  const keyText = JSON.stringify(keys);
  useEffect(() => {
    if (keyRef.current.length) return controller.register(layer, { visible, keys: keyRef.current });
  }, [controller, layer, visible, keyText]);
}

/**
 * Temporary compatibility for the two-tab screen until the integrated screen replaces it: it routes the screen's
 * active analysis reads through the same controller, which stage 4 removes with that screen.
 */
export function useLegacyAnalysisFreshness() {
  const controller = useAnalysisLive();
  useEffect(() => controller.legacy(true), [controller]);
}
