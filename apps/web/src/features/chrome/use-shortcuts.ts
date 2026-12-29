import { countUse } from '@/features/telemetry/count';
import { useEffect } from "react";
import { isComposingKey } from "@/components/ui/composing";
import { openSettings, useDialogStore } from "@/state/dialog-store";
import { isNarrow, isSearchShown, useViewStore } from "@/state/view-store";
import { closeReaderStep, closeView } from "@/state/history-step";
import { useConversation } from "@/features/coordinator/coordinator";
import { focusCoordinator as focusComposer, leaveCoordinator as leaveComposer, focusReader } from "@/features/coordinator/editor/draft";
import { closeFrontDeskTab } from "@/features/inbox/desk-tabs";
import { closeShownPhoneTab } from "@/features/inbox/phone-tabs";
import { ESCAPE_LAYER, escapeLayerOver, useEscapeLayer } from "@/lib/escape-layer";
import { canGoBack, canGoForward } from "@/lib/history";
import { stepBack, stepForward } from "@/state/reader-position";
import { dismissSearch, focusSearchInput, openSearchAndFocus } from "./search-ref";

/** Page-wide shortcuts; the shared Escape listener calls the lowest reading layer here. */
export function useGlobalShortcuts() {
  useEscapeLayer(true, 0, (event) => {
    const dialogs = useDialogStore.getState();
    const view = useViewStore.getState();
    const inComposer = event.target instanceof Element && !!event.target.closest("[data-one-input-area]");
    if (dialogs.dialog?.kind === "input") { dialogs.close(); return true; }
    if (dialogs.dialog) return false;
    const input = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-search-input]") : null;
    if (inComposer) leaveComposer();
    else if (!input && (view.reader.open || view.automation)) closeReaderStep();
    else if (!input && view.selected) view.closeDetail();
    else if (input || isSearchShown(view)) {
      dismissSearch(input?.dataset.searchScope, { restoreFocus: true });
    } else return false;
    return true;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isComposingKey(event)) return;
      const dialogs = useDialogStore.getState();
      const view = useViewStore.getState();
      const inComposer = event.target instanceof Element && !!event.target.closest("[data-one-input-area]");
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "j" && !dialogs.dialog && view.reader.open) {
        event.preventDefault();
        countUse('key.focus');
        if (inComposer) focusReader(); else focusComposer();
        return;
      }
      // ⌘, (Ctrl+, off a Mac) opens the settings at their usual tab, from an input too, as ⌘K does; already open, they stay as they are.
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key === ",") {
        event.preventDefault();
        if (dialogs.dialog?.kind === "settings") return;
        countUse('key.settings');
        if (!dialogs.dialog) return openSettings();
        // As below: open after the closing dialog has handed focus back to its opener.
        dialogs.close(() => setTimeout(() => setTimeout(() => openSettings())));
        return;
      }
      const plain = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      // The browser's own keys for these on a Mac. Handled here, the step keeps the reading position as the buttons do.
      if (plain && (event.key === "[" || event.key === "]")) {
        event.preventDefault();
        if (event.repeat) return;
        if (event.key === "[" && canGoBack()) { countUse('reader.back'); stepBack(); }
        else if (event.key === "]" && canGoForward()) { countUse('history.forward'); stepForward(); }
        return;
      }
      // Reaches the page in the desktop app and an installed window; a browser closes its own tab first.
      if (plain && event.key.toLowerCase() === "w") {
        const narrow = isNarrow();
        // The unfolded conversation covers a narrow window's tabs; folded, its input stands under them.
        const covered = dialogs.dialog || escapeLayerOver(ESCAPE_LAYER.popup - 1, document) || narrow && useConversation.getState().expanded;
        // A held key, or one over what covers the tabs, closes nothing, the window included.
        if (event.repeat || covered) event.preventDefault();
        else if (narrow ? closeShownPhoneTab() : closeFrontDeskTab()) event.preventDefault();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        countUse('key.search');
        const focusSearch = () => {
          const focused = focusSearchInput();
          if (focused?.dataset.searchScope === "automations") return;
          openSearchAndFocus();
        };
        // A diff or a file read in the list's place gives it back first: the search stands over the list.
        if (useViewStore.getState().view && !dialogs.dialog) {
          // Its closing is a step back in history: focus the search once it is gone and has handed its focus back.
          const stop = useViewStore.subscribe(state => { if (!state.view) { stop(); setTimeout(focusSearch); } });
          closeView();
          return;
        }
        if (!dialogs.dialog) return focusSearch();
        // Wait until the dialog actually closes, including any decision about its draft.
        // Its own focus return runs before the search box takes focus.
        dialogs.close(() => setTimeout(() => setTimeout(focusSearch)));
      }
    };
    // The other shortcuts keep their document capture behavior.
    document.addEventListener("keydown", onKey, { capture: true });
    return () => document.removeEventListener("keydown", onKey, { capture: true });
  }, []);
}
