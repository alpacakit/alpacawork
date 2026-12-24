import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { SCROLL_AWAY_END_ROOM, watchScrollAway } from "@/lib/scroll-away";
import { useConversation } from "@/features/coordinator/coordinator";
import { answersIn, draftDocument, sameAnswer } from "@/features/coordinator/editor/document";
import { readInputDraftValues } from "@/features/coordinator/editor/draft";
import { draftKey, useDraftStore } from "@/features/forms/draft-store";
import { hasNewUnreadReply } from "@/features/coordinator/read-boundary";
import type { ReadingFoot } from "@/features/reader/reader-header-away";
import { useBar } from "@/state/bar";
import { settingsSurfaceKind, useDialogStore } from "@/state/dialog-store";
import { isSearchShown, screenMoved, screenNavigation, useViewStore } from "@/state/view-store";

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
  // The settings are asked about in the input while they are open.
  if (settingsSurfaceKind(useDialogStore.getState().dialog)) return true;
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

/** Whether `next` holds an answer `previous` did not: one newly put in, or another choice for its question. */
function answerPutIn(previous: Record<string, string>, next: Record<string, string>): boolean {
  // Most changes are typing with no answer in the input, which needs no reading.
  if (previous.doc === next.doc || !next.doc?.includes('"answerLabel"')) return false;
  const before = answersIn(draftDocument(previous));
  return answersIn(draftDocument(next)).some(answer => !before.some(was => sameAnswer(was, answer) && was.answer === answer.answer));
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
    reveal: () => {
      const root = rootRef.current;
      if (!root) return;
      if (reader.current) reader.current();
      else writeFoot(root, false);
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

    const stopConversation = useConversation.subscribe((state, previous) => {
      if ((state.expanded && !previous.expanded) || hasNewUnreadReply(state.conversation, previous.conversation)) foot.reveal();
    });

    // A choice pressed in a report only goes into the input: bring the input up, where it is seen and sent from.
    const stopDraft = useDraftStore.subscribe((state, previous) => {
      const { root: workspace, conversation } = useConversation.getState();
      const key = draftKey(workspace, "coordinator", conversation?.id ?? "loading");
      if (answerPutIn(readInputDraftValues(previous.entries, key), readInputDraftValues(state.entries, key))) foot.reveal();
    });

    const stopSettings = useDialogStore.subscribe(state => {
      if (settingsSurfaceKind(state.dialog)) { barWatcher.reveal(); foot.reveal(); }
    });

    const stopView = useViewStore.subscribe((state, previous) => {
      if (screenMoved(screenNavigation(previous), screenNavigation(state))) {
        barWatcher.reveal();
        foot.reveal();
      }
      // Open search releases the inert bar before the synchronous commit tries to focus its input.
      if (isSearchShown(state) && !isSearchShown(previous)) barWatcher.reveal();
    });

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("[data-coordinator-card], [data-coordinator-fold-area]")) foot.reveal();
    };
    root.addEventListener("focusin", onFocusIn);

    // A composer or send-grace control can open without receiving focus.
    const footObserver = new MutationObserver(() => {
      if (root.dataset.footAway === "hidden" && foot.isProtected()) foot.reveal();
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
      stopDraft();
      stopSettings();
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
