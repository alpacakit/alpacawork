import { create } from "zustand";
import type { IconName } from "@/components/ui/icon";
import { viewerTarget, type CheckCatalogView, type DeliverableView } from "@/domain/viewer-target";
import { validChangeHistoryView } from "./place";

export type ChangeHistoryDetailTab =
  | { id: string; view: string; kind: "check-catalog"; project: string; viewOptions: CheckCatalogView; title: string }
  | { id: string; view: string; kind: "deliverable"; deliverableId: string; viewOptions: DeliverableView; title: string }
  | { id: string; view: string; kind: "automation"; automationId: string; title: string };

export function changeHistoryTabIcon(tab: Pick<ChangeHistoryDetailTab, "kind">): IconName {
  if (tab.kind === "check-catalog") return "checks";
  if (tab.kind === "deliverable") return "file";
  return "play";
}

/** Derives a tab descriptor from a validated `chView` string when opening via URL or Back/Forward. */
export function detailTabFromView(rawView: string, fallbackTitle?: string): ChangeHistoryDetailTab | null {
  const view = validChangeHistoryView(rawView);
  if (!view) return null;
  const target = viewerTarget(view);
  if (!target) return null;
  if (target.kind === "check-catalog") {
    const label = fallbackTitle ?? (target.check ? target.check : target.task);
    return {
      id: view,
      view,
      kind: "check-catalog",
      project: target.task,
      viewOptions: { check: target.check, path: target.path, scope: target.scope },
      title: label,
    };
  }
  if (target.kind === "deliverable") {
    const label = fallbackTitle ?? (target.version ? `${target.id}@${target.version}` : target.id);
    return {
      id: view,
      view,
      kind: "deliverable",
      deliverableId: target.id,
      viewOptions: {
        version: target.version,
        mode: target.mode,
        against: target.against,
        history: target.history,
        part: target.part,
      },
      title: label,
    };
  }
  if (target.kind === "automation") {
    return {
      id: view,
      view,
      kind: "automation",
      automationId: target.automationId,
      title: fallbackTitle ?? target.automationId,
    };
  }
  return null;
}

type ChangeHistoryTabsState = {
  /** Open detail tabs beside the fixed Change History timeline tab. Canonical active view lives in `useViewStore.changes.view`. */
  tabs: ChangeHistoryDetailTab[];
  /** Last activated tab view so collapsed phone sheets can reopen to the same tab. */
  lastActiveView: string | null;
  ensureTab: (rawView: string, title?: string) => ChangeHistoryDetailTab | null;
  setTabTitle: (view: string, title: string) => void;
  updateTabView: (oldView: string, nextView: string) => void;
  closeTab: (view: string) => { nextView: string | undefined };
  reset: () => void;
};

export const useChangeHistoryTabs = create<ChangeHistoryTabsState>((set, get) => ({
  tabs: [],
  lastActiveView: null,
  ensureTab: (rawView, title) => {
    const derived = detailTabFromView(rawView, title);
    if (!derived) return null;
    const existing = get().tabs.find((tab) => tab.view === derived.view);
    if (existing) {
      if (title && existing.title !== title) {
        const updated = { ...existing, title };
        set((state) => ({
          tabs: state.tabs.map((tab) => (tab.view === derived.view ? updated : tab)),
          lastActiveView: derived.view,
        }));
        return updated;
      }
      if (get().lastActiveView !== derived.view) {
        set({ lastActiveView: derived.view });
      }
      return existing;
    }
    set((state) => ({ tabs: [...state.tabs, derived], lastActiveView: derived.view }));
    return derived;
  },
  setTabTitle: (view, title) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    const existing = get().tabs.find((tab) => tab.view === view);
    if (!existing || existing.title === trimmed) return;
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.view === view ? { ...tab, title: trimmed } : tab)),
    }));
  },
  updateTabView: (oldView, nextView) => {
    const existing = get().tabs.find((tab) => tab.view === oldView);
    const derived = detailTabFromView(nextView, existing?.title);
    if (!derived) return;
    set((state) => ({
      tabs: state.tabs
        .filter((tab) => tab.view !== nextView || tab.view === oldView)
        .map((tab) => (tab.view === oldView ? derived : tab)),
      lastActiveView: state.lastActiveView === oldView ? nextView : state.lastActiveView,
    }));
  },
  closeTab: (view) => {
    const current = get().tabs;
    const index = current.findIndex((tab) => tab.view === view);
    if (index < 0) return { nextView: undefined };
    const remaining = current.filter((tab) => tab.view !== view);
    const fallback = remaining[index] ?? remaining[index - 1];
    set((state) => ({
      tabs: remaining,
      lastActiveView: state.lastActiveView === view ? (fallback?.view ?? null) : state.lastActiveView,
    }));
    return { nextView: fallback?.view };
  },
  reset: () => set({ tabs: [], lastActiveView: null }),
}));
