import { startTransition, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { faceOf, isSearchShown, useViewStore } from "@/state/view-store";
import { cn } from "@/lib/utils";
import { registerSearchClose } from "./search-ref";

export type SearchScope = "auto" | "tasks" | "automations";

/**
 * The search box (⌘K): in the app bar when it fits; otherwise the bar's button opens its row.
 * A search shows results in the list's place; the groups of the list stand in for a state filter.
 */
export function useSearchWords(scope: SearchScope = "auto") {
  const { t } = useTranslation(["chrome", "automations"]);
  const automations = useViewStore(state => !!state.automations);
  const forAutomations = scope === "automations" || (scope === "auto" && automations);
  return forAutomations ? { label: t("automations:search.label"), placeholder: t("automations:search.placeholder") }
    : { label: t("toolbar.searchLabel"), placeholder: t("toolbar.searchPlaceholder") };
}

export function SearchField({ className, scope = "auto", compact = false }: {
  className?: string;
  scope?: SearchScope;
  compact?: boolean;
}) {
  const { label, placeholder } = useSearchWords(scope);
  const face = useViewStore(faceOf);
  const query = useViewStore((state) => state.query);
  const { setQuery } = useViewStore.getState();
  const activeScope = scope === "auto" || (scope === "automations" ? face === "automations" : face !== "automations");
  const shownQuery = activeScope ? query : "";
  const [draft, setDraft] = useState(shownQuery);
  const composing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => { if (timer.current !== null) clearTimeout(timer.current); timer.current = null; };
  const apply = (value: string) => {
    // Clearing a task-scoped field while still on automations must not wipe the automations filter query.
    if (scope === "tasks" && !value && faceOf(useViewStore.getState()) === "automations") return;
    setQuery(value, scope === "tasks" ? { leaveFace: true } : undefined);
  };
  const settle = (value: string) => {
    cancel();
    // The index cannot search yet. Record the edit now so the initial URL read
    // does not replace it if the first snapshot arrives during the debounce.
    if (!useViewStore.getState().navigationReady) { apply(value); return; }
    timer.current = setTimeout(() => {
      timer.current = null;
      startTransition(() => apply(value));
    }, 150);
  };
  useEffect(() => { if (!composing.current) { cancel(); setDraft(shownQuery); } }, [shownQuery]);
  // The screen's face changing (Use, Analysis, Settings, today's marks, a task opened from the analysis, a notification,
  // Back or Forward: every one goes through the store's face, `faceOf`) drops an edit not yet applied, so a search typed
  // just before cannot show its results over the face just chosen.
  // A conversion under way when it changes is dropped too: its confirmation then runs no search.
  const dropped = useRef(false);
  useEffect(() => useViewStore.subscribe((state, before) => {
    if (faceOf(state) === faceOf(before) || timer.current === null && !composing.current) return;
    cancel();
    if (composing.current) dropped.current = true;
    const nextActive = scope === "auto" || (scope === "automations" ? faceOf(state) === "automations" : faceOf(state) !== "automations");
    setDraft(nextActive ? state.query : "");
  }), [scope]);
  useEffect(() => cancel, []);
  return (
    <label className={cn("flex h-control-md min-w-0 items-center gap-2 rounded-md border border-lit-line bg-field px-2 text-muted focus-within:border-ink", className)}>
      <Icon name="search" className={compact ? "size-3.5 flex-none" : undefined} />
      <input
        ref={(input) => registerSearchClose(input, () => { cancel(); setDraft(""); })}
        data-search-input
        data-search-scope={scope}
        type="search"
        name="q"
        value={draft}
        onChange={(event) => {
          const value = event.target.value;
          setDraft(value);
          if (!composing.current && !(event.nativeEvent as InputEvent).isComposing) settle(value);
        }}
        onCompositionStart={() => { composing.current = true; dropped.current = false; cancel(); }}
        onCompositionEnd={(event) => {
          composing.current = false;
          if (dropped.current) { dropped.current = false; setDraft(activeScope ? useViewStore.getState().query : ""); return; }
          setDraft(event.currentTarget.value); settle(event.currentTarget.value);
        }}
        placeholder={placeholder}
        aria-label={label}
        className={cn("h-control-sm w-full min-w-0 border-0 bg-transparent px-0.5 py-px text-sm text-ink outline-none", compact && "h-6 text-xs")}
      />
      {!compact && activeScope && <span className="flex-none text-xs whitespace-nowrap text-soft narrow:hidden">⌘ K</span>}
    </label>
  );
}

/** The search row is behind the compact bar's button, so the list starts higher; a search keeps it shown. */
export function NarrowSearchRow() {
  const shown = useViewStore(isSearchShown);
  if (!shown) return null;
  return <div data-search-row className="hidden flex-none pb-2 compactbar:flex"><SearchField className="h-11 flex-1" /></div>;
}
