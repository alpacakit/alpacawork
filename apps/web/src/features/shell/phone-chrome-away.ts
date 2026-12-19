import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { SCROLL_AWAY_END_ROOM, watchScrollAway } from "@/lib/scroll-away";
import { useConversation } from "@/features/coordinator/coordinator";
import { hasNewUnreadReply } from "@/features/coordinator/read-boundary";
import type { ReadingFoot } from "@/features/reader/reader-header-away";
import { useBar } from "@/state/bar";
import { isSearchShown, storedReaderTask, useViewStore } from "@/state/view-store";

function isMainVerticalScroller(root: HTMLElement, element: HTMLElement): boolean {
  if (!root.contains(element)) return false;
  if (!element.closest("#main")) return false;
  if (element.closest(".reader-reading, [data-viewer-dock], [data-coordinator-panel], [role='dialog']")) return false;
  return element.scrollHeight > element.clientHeight + 1;
}

function isBarProtected(root: HTMLElement): boolean {
  if (document.querySelector("[data-bar-menu], [data-limits-menu]")) return true;
  const bar = root.querySelector("[data-bar]");
  if (!bar) return false;
  return Boolean(bar.querySelector('[data-inbox-search], [aria-expanded="true"], :focus-visible, form'));
}

function isFootProtected(root: HTMLElement): boolean {
  if (useConversation.getState().expanded) return true;
  if (document.querySelector("[data-viewer-dock][data-open]")) return true;
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest("[data-coordinator-card], [data-coordinator-fold-area]")) {
    return true;
  }
  const card = root.querySelector("[data-coordinator-card]");
  if (card && (!card.hasAttribute("data-coordinator-folded")
    || card.querySelector('[data-composer-frame], [data-recording], [aria-expanded="true"]'))) {
    return true;
  }
  const foldArea = root.querySelector("[data-coordinator-fold-area]");
  if (foldArea?.querySelector('[data-coordinator-pill-split], [aria-expanded="true"]')) return true;
  return false;
}

function writeFoot(root: HTMLElement, hidden: boolean) {
  root.dataset.footAway = hidden ? "hidden" : "shown";
  const card = root.querySelector<HTMLElement>("[data-coordinator-card]");
  if (card) card.inert = hidden && card.hasAttribute("data-coordinator-folded");
  const row = root.querySelector<HTMLElement>("[data-coordinator-fold-row]");
  if (row) row.inert = hidden;
}

/** The list and reader have separate scrollports; the visible reader owns its header and the shared foot together. */
export function usePhoneChromeAway(rootRef: RefObject<HTMLDivElement | null>): ReadingFoot {
  const reader = useRef<(() => void) | null>(null);
  const foot = useMemo<ReadingFoot>(() => ({
    setHidden: hidden => { if (rootRef.current) writeFoot(rootRef.current, hidden); },
    isProtected: () => rootRef.current !== null && isFootProtected(rootRef.current),
    attach: reveal => {
      reader.current = reveal;
      return () => { reader.current = null; };
    },
  }), [rootRef]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const writeBar = (hidden: boolean) => {
      root.dataset.barAway = hidden ? "hidden" : "shown";
      const inner = root.querySelector<HTMLElement>("[data-bar-inner]");
      if (inner) inner.inert = hidden;
    };

    writeBar(false);
    writeFoot(root, false);

    const barWatcher = watchScrollAway({
      source: document,
      accepts: element => isMainVerticalScroller(root, element),
      height: () => useBar.getState().height,
      bottomRoom: () => SCROLL_AWAY_END_ROOM,
      hidden: () => root.dataset.barAway === "hidden",
      setHidden: hidden => {
        writeBar(hidden);
        if (!reader.current && (!hidden || !foot.isProtected())) writeFoot(root, hidden);
      },
      controls: () => root.querySelector("[data-bar]"),
      isProtected: () => isBarProtected(root),
    });

    const revealFoot = () => {
      if (reader.current) reader.current();
      else writeFoot(root, false);
    };

    const stopConversation = useConversation.subscribe((state, previous) => {
      if ((state.expanded && !previous.expanded) || hasNewUnreadReply(state.conversation, previous.conversation)) revealFoot();
    });

    const stopView = useViewStore.subscribe((state, previous) => {
      if (placeKey(state) !== placeKey(previous)) {
        barWatcher.reveal();
        revealFoot();
      }
      // Open search releases the inert bar before the synchronous commit tries to focus its input.
      if (isSearchShown(state) && !isSearchShown(previous)) barWatcher.reveal();
    });

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("[data-coordinator-card], [data-coordinator-fold-area]")) revealFoot();
    };
    root.addEventListener("focusin", onFocusIn);

    // A composer or send-grace control can open without receiving focus.
    const footObserver = new MutationObserver(() => {
      if (root.dataset.footAway === "hidden" && foot.isProtected()) revealFoot();
    });
    footObserver.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-coordinator-folded", "data-recording", "data-open", "aria-expanded"],
    });

    return () => {
      barWatcher.stop();
      stopConversation();
      stopView();
      root.removeEventListener("focusin", onFocusIn);
      footObserver.disconnect();
      writeBar(false);
      writeFoot(root, false);
      delete root.dataset.barAway;
      delete root.dataset.footAway;
    };
  }, [foot, rootRef]);

  return foot;
}

function placeKey(state: ReturnType<typeof useViewStore.getState>): string {
  return [
    state.project ?? "",
    state.list,
    state.automations ?? "",
    state.analysis ?? "",
    storedReaderTask(state) ?? state.reader.address ?? "",
    state.automation?.id ?? "",
  ].join("|");
}
