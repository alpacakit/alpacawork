import { flushSync } from "react-dom";
import { faceOf, isSearchShown, useViewStore } from "@/state/view-store";

type SearchViewSlice = Pick<
  ReturnType<typeof useViewStore.getState>,
  "automations" | "analysis" | "changes" | "searchOpen" | "query"
>;

/**
 * Single Owner for whether a scoped list header is currently displaying its search bar:
 * the desktop tasks header (`scope="tasks"`) stays independent of the automations filter query.
 */
export function isListSearchOpen(
  state: SearchViewSlice,
  scope: "auto" | "tasks" | "automations" = "tasks",
): boolean {
  return scope === "tasks" && faceOf(state) === "automations" ? state.searchOpen : isSearchShown(state);
}

/**
 * Open search synchronously inside the user gesture and move focus to its input so iOS Safari brings up its keyboard.
 * An optional `beforeOpen` callback (such as unmounting the phone menu drawer) runs in the same synchronous commit.
 */
export function openSearchAndFocus(beforeOpen?: () => void): HTMLInputElement | null {
  flushSync(() => {
    beforeOpen?.();
    useViewStore.getState().openSearch();
  });
  return focusSearchInput();
}

export function dismissSearch(scope?: string, { restoreFocus = false }: { restoreFocus?: boolean } = {}) {
  cancelPendingSearch();
  const view = useViewStore.getState();
  if (scope === "tasks" && faceOf(view) === "automations") view.closeSearch();
  else if (isSearchShown(view)) view.toggleSearch();
  if (restoreFocus) {
    requestAnimationFrame(() => {
      // Desktop returns focus to an open/pinned rail search button when visible on screen, otherwise lands on the
      // header's project trigger so closing search never pops a closed hover rail open. On a phone, both triggers share one button.
      const toggle = findVisible("[data-search-toggle]");
      const visibleToggle =
        toggle && !toggle.closest('[data-inbox-rail-mode="hover"] [data-inbox-rail]:not([data-inbox-rail-open])')
          ? toggle
          : null;
      const opener = visibleToggle
        ?? findVisible("[data-bar-menu-trigger]")
        ?? findVisible("[data-project-trigger]");
      opener?.focus();
    });
  }
}

/** Focus the search box currently drawn by the container query, returning the focused input if any. */
export function focusSearchInput(): HTMLInputElement | null {
  const input = findVisible<HTMLInputElement>("[data-search-input]");
  if (input) { input.focus(); return input; }
  return null;
}

function findVisible<T extends HTMLElement = HTMLElement>(selector: string): T | null {
  for (const element of document.querySelectorAll<T>(selector)) {
    if (element.getClientRects().length) return element;
  }
  return null;
}

const pending = new WeakMap<HTMLInputElement, () => void>();

/** The field owns its delayed edit; closing search tells each mounted field to discard it. */
export function registerSearchClose(input: HTMLInputElement | null, close: () => void) {
  if (input) pending.set(input, close);
}

function cancelPendingSearch() {
  for (const input of document.querySelectorAll<HTMLInputElement>("[data-search-input]")) pending.get(input)?.();
}
