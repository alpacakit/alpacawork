import { useLayoutEffect, type RefObject } from "react";
import { watchScrollAway } from "@/lib/scroll-away";
import { useConversation } from "@/features/coordinator/coordinator";
import { useBar } from "@/state/bar";
import { useViewStore } from "@/state/view-store";

/** Reveal chrome again once the person reaches within this distance of the scroller's end. */
const BOTTOM_REVEAL_ROOM = 24;

function isMainVerticalScroller(root: HTMLElement, element: HTMLElement): boolean {
  if (!root.contains(element)) return false;
  if (!element.closest("#main")) return false;
  if (element.closest(".reader-reading, [data-viewer-dock], [data-coordinator-panel], [role='dialog']")) return false;
  return element.scrollHeight > element.clientHeight + 1;
}

function isReaderVerticalScroller(root: HTMLElement, element: HTMLElement): boolean {
  if (!root.contains(element)) return false;
  return element.matches("[data-reader-content]") && Boolean(element.closest(".reader-reading"));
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

function latestTurnKey(): string {
  const turns = useConversation.getState().conversation?.turns;
  const last = turns?.[turns.length - 1];
  return last ? `${turns.length}:${last.id}:${last.answer?.length ?? 0}:${last.endedAt ?? ""}` : "0";
}

/**
 * Coordinates phone scroll-away chrome (top bar and folded coordinator foot) using the same
 * `watchScrollAway` / `followReading` owner and 200ms compositor-only transitions as `useReaderHeaderAway`.
 * Mutates only `data-bar-away`, `data-foot-away`, and `inert` directly on the DOM so scrolling causes
 * zero React re-renders and zero layout reflow.
 */
export function usePhoneChromeAway(rootRef: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const writeBar = (hidden: boolean) => {
      const next = hidden ? "hidden" : "shown";
      if (root.dataset.barAway === next) return;
      root.dataset.barAway = next;
      const inner = root.querySelector<HTMLElement>("[data-bar-inner]");
      if (inner) inner.inert = hidden;
    };

    const writeFoot = (hidden: boolean) => {
      const next = hidden ? "hidden" : "shown";
      if (root.dataset.footAway === next) return;
      root.dataset.footAway = next;
      const card = root.querySelector<HTMLElement>("[data-coordinator-card]");
      if (card) {
        if (card.hasAttribute("data-coordinator-folded")) card.inert = hidden;
        else if (!hidden) card.inert = false;
      }
      const foldRow = root.querySelector<HTMLElement>("[data-coordinator-fold-row]");
      if (foldRow) foldRow.inert = hidden;
    };

    root.dataset.barAway = "shown";
    root.dataset.footAway = "shown";

    const barWatcher = watchScrollAway({
      source: document,
      accepts: element => isMainVerticalScroller(root, element),
      height: () => useBar.getState().height,
      bottomRoom: () => BOTTOM_REVEAL_ROOM,
      hidden: () => root.dataset.barAway === "hidden",
      setHidden: hidden => {
        writeBar(hidden);
        if (hidden) {
          if (!isFootProtected(root)) writeFoot(true);
        } else {
          writeFoot(false);
        }
      },
      controls: () => root.querySelector("[data-bar]"),
      isProtected: () => isBarProtected(root),
    });

    const readerFootWatcher = watchScrollAway({
      source: document,
      accepts: element => isReaderVerticalScroller(root, element),
      height: () => {
        const header = root.querySelector<HTMLElement>(".reader-reading [data-reader-header]");
        return header?.offsetHeight ?? useBar.getState().height;
      },
      bottomRoom: () => BOTTOM_REVEAL_ROOM,
      hidden: () => root.dataset.footAway === "hidden",
      setHidden: hidden => {
        if (hidden && isFootProtected(root)) return;
        writeFoot(hidden);
      },
      controls: () => root.querySelector("[data-coordinator-card]"),
      isProtected: () => isFootProtected(root),
    });

    const revealFoot = () => {
      readerFootWatcher.reveal();
      writeFoot(false);
    };

    const revealAll = () => {
      barWatcher.reveal();
      readerFootWatcher.reveal();
      writeBar(false);
      writeFoot(false);
    };

    let lastTurn = latestTurnKey();
    const stopConversation = useConversation.subscribe(state => {
      if (state.expanded) {
        revealFoot();
        return;
      }
      const nextTurn = latestTurnKey();
      if (nextTurn !== lastTurn) {
        lastTurn = nextTurn;
        revealFoot();
      }
    });

    let lastPlace = placeKey(useViewStore.getState());
    const stopView = useViewStore.subscribe(state => {
      const nextPlace = placeKey(state);
      if (nextPlace !== lastPlace) {
        lastPlace = nextPlace;
        revealAll();
      }
    });

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.closest("[data-bar]")) {
        barWatcher.reveal();
        writeBar(false);
      } else if (target.closest("[data-coordinator-card], [data-coordinator-fold-area]")) {
        revealFoot();
      }
    };
    root.addEventListener("focusin", onFocusIn);

    // Watch composer opening or send-grace split pills inside the coordinator foot so it returns immediately.
    const footObserver = new MutationObserver(() => {
      if (root.dataset.footAway === "hidden" && isFootProtected(root)) revealFoot();
    });
    footObserver.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-coordinator-folded", "data-recording", "data-open", "aria-expanded"],
    });

    return () => {
      barWatcher.stop();
      readerFootWatcher.stop();
      stopConversation();
      stopView();
      root.removeEventListener("focusin", onFocusIn);
      footObserver.disconnect();
      writeBar(false);
      writeFoot(false);
      delete root.dataset.barAway;
      delete root.dataset.footAway;
    };
  }, [rootRef]);
}

function placeKey(state: ReturnType<typeof useViewStore.getState>): string {
  return [
    state.project ?? "",
    state.list,
    state.automations ?? "",
    state.analysis ?? "",
    state.reader.task ?? "",
    state.reader.automation?.id ?? "",
  ].join("|");
}
