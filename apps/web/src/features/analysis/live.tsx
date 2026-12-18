import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { assessRead } from "@/data/resources";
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

type LayerState = { visible: boolean; queries: Map<string, QueryKey> };
type LiveController = {
  registerQuery(layer: AnalysisLiveLayer, key: QueryKey): () => void;
  setLayerVisible(layer: AnalysisLiveLayer, visible: boolean): void;
  legacy(active: boolean): () => void;
  refreshVisible(force: boolean): void;
};

const LiveContext = createContext<LiveController | null>(null);
const keyId = (key: QueryKey) => JSON.stringify(key);

function createController(client: QueryClient): LiveController {
  const layers = new Map<AnalysisLiveLayer, LayerState>();
  let legacyCount = 0;
  const stateOf = (layer: AnalysisLiveLayer) => {
    let state = layers.get(layer);
    if (!state) { state = { visible: false, queries: new Map() }; layers.set(layer, state); }
    return state;
  };
  const refreshKey = (key: QueryKey, force: boolean) => {
    const query = readQuery(client, key);
    if (!query || query.state.fetchStatus !== "idle") return;
    const failed = query.state.status === "error";
    const loaded = query.state.data !== undefined;
    if (!failed && !loaded) return;
    const assessment = loaded ? assessRead(client, query) : null;
    if (!failed && !force && !query.state.isInvalidated && !assessment?.needsRead) return;
    void query.fetch(undefined, { cancelRefetch: false }).catch(() => {});
  };
  const refreshKeys = (keys: Iterable<QueryKey>, force: boolean, seen: Set<string>) => {
    for (const key of keys) {
      const id = keyId(key);
      if (seen.has(id)) continue;
      seen.add(id);
      refreshKey(key, force);
    }
  };
  const refreshVisible = (force: boolean) => {
    const seen = new Set<string>();
    const visibleKeys = [...layers.values()].filter(state => state.visible).flatMap(state => [...state.queries.values()]);
    refreshKeys(visibleKeys, force, seen);
    if (legacyCount > 0) {
      const active = client.getQueryCache().findAll({ type: "active", predicate: query => query.queryKey[0] === "analysis-view" })
        .map(query => query.queryKey);
      refreshKeys(active, force, seen);
    }
  };
  return {
    registerQuery(layer, key) {
      const id = keyId(key);
      stateOf(layer).queries.set(id, key);
      return () => {
        const state = layers.get(layer);
        if (state?.queries.get(id) === key) state.queries.delete(id);
      };
    },
    setLayerVisible(layer, visible) {
      const state = stateOf(layer);
      if (state.visible === visible) return;
      state.visible = visible;
      if (visible) refreshKeys(state.queries.values(), false, new Set());
    },
    legacy(active) {
      if (active) legacyCount++;
      return () => { if (active) legacyCount = Math.max(0, legacyCount - 1); };
    },
    refreshVisible,
  };
}

/** The one owner of analysis visibility, revision coalescing, and refetch of visible layers. */
export function AnalysisLiveProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const workspace = useWorkspaceStore();
  const controller = useMemo(() => createController(client), [client]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
    const stopTimer = () => { if (timer !== undefined) { clearTimeout(timer); timer = undefined; } };
    const unsubscribe = workspace.subscribe((next, before) => {
      if (next.info.rev === before.info.rev) return;
      if (hidden() || timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (hidden()) return;
        controller.refreshVisible(true);
      }, FRESH_AFTER_MS);
    });
    const onVisibility = () => {
      if (hidden()) return;
      stopTimer();
      controller.refreshVisible(false);
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    return () => {
      unsubscribe();
      stopTimer();
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [controller, workspace]);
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
export function useAnalysisLayer(layer: ProximityLayer, root: HTMLElement | null) {
  const controller = useAnalysisLive();
  const [node, setNode] = useState<HTMLElement | null>(null);
  const supported = typeof IntersectionObserver !== "undefined";
  const [near, setNear] = useState(() => layer === "core" || !supported);
  const [visible, setVisible] = useState(() => layer === "core" || !supported);
  useEffect(() => {
    if (supported || !node || !root) return;
    setNear(true);
    setVisible(true);
  }, [supported, node, root]);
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
  useEffect(() => {
    controller.setLayerVisible(layer, visible);
    return () => controller.setLayerVisible(layer, false);
  }, [controller, layer, visible]);
  return { ref: setNode, near, visible };
}

/** An on-demand panel (check detail or drill-down): visible only while open. */
export function useAnalysisPanel(layer: PanelLayer, open: boolean) {
  const controller = useAnalysisLive();
  useEffect(() => {
    controller.setLayerVisible(layer, open);
    return () => controller.setLayerVisible(layer, false);
  }, [controller, layer, open]);
}

/**
 * Temporary compatibility for the two-tab screen until the integrated screen replaces it: it routes the screen's
 * active analysis reads through the same controller, which stage 4 removes with that screen.
 */
export function useLegacyAnalysisFreshness() {
  const controller = useAnalysisLive();
  useEffect(() => controller.legacy(true), [controller]);
}
