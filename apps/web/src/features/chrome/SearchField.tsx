import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { useTypingPause } from "@/components/ui/typing-pause";
import { faceOf, useViewStore } from "@/state/view-store";
import { cn } from "@/lib/utils";
import { registerSearchClose } from "./search-ref";
import { commandKey } from "./shortcut-label";

export type SearchScope = "auto" | "tasks" | "automations";

/**
 * The search box (⌘K): the bar's button opens its row.
 * A search shows results in the list's place; the groups of the list stand in for a state filter.
 */
function useSearchWords(scope: SearchScope = "auto") {
  const { t } = useTranslation(["chrome", "automations"]);
  const automations = useViewStore(state => !!state.automations);
  const forAutomations = scope === "automations" || (scope === "auto" && automations);
  return forAutomations
    ? { label: t("automations:search.inputLabel"), placeholder: t("automations:search.placeholder") }
    : { label: t("toolbar.searchInputLabel"), placeholder: t("toolbar.searchPlaceholder") };
}

export function SearchField({ className, scope = "auto", compact = false, showShortcut = true }: {
  className?: string;
  scope?: SearchScope;
  compact?: boolean;
  showShortcut?: boolean;
}) {
  const { label, placeholder } = useSearchWords(scope);
  const face = useViewStore(faceOf);
  const query = useViewStore((state) => state.query);
  const { setQuery } = useViewStore.getState();
  const activeScope = scope === "auto" || (scope === "automations" ? face === "automations" : face !== "automations");
  const shownQuery = activeScope ? query : "";
  const [draft, setDraft] = useState(shownQuery);
  const apply = (value: string) => {
    // Clearing a task-scoped field while still on automations must not wipe the automations filter query.
    if (scope === "tasks" && !value && faceOf(useViewStore.getState()) === "automations") return;
    setQuery(value, scope === "tasks" ? { leaveFace: true } : undefined);
  };
  // Until the index can search, an edit is recorded at once so the initial URL read does not replace it if the first
  // snapshot arrives during the pause.
  const typing = useTypingPause(apply, () => !useViewStore.getState().navigationReady);
  const { cancel, settle } = typing;
  useEffect(() => { if (!typing.composing()) { cancel(); setDraft(shownQuery); } }, [shownQuery]);
  // The screen's face changing (Use, Analysis, Settings, today's marks, a task opened from the analysis, a notification,
  // Back or Forward: every one goes through the store's face, `faceOf`) drops an edit not yet applied, so a search typed
  // just before cannot show its results over the face just chosen.
  // A conversion under way when it changes is dropped too: its confirmation then runs no search.
  const dropped = useRef(false);
  useEffect(() => useViewStore.subscribe((state, before) => {
    if (faceOf(state) === faceOf(before) || !typing.pending()) return;
    cancel();
    if (typing.composing()) dropped.current = true;
    const nextActive = scope === "auto" || (scope === "automations" ? faceOf(state) === "automations" : faceOf(state) !== "automations");
    setDraft(nextActive ? state.query : "");
  }), [scope]);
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
          setDraft(event.target.value);
          typing.changed(event);
        }}
        onCompositionStart={() => { typing.compositionStarted(); dropped.current = false; }}
        onCompositionEnd={(event) => {
          typing.compositionEnded();
          if (dropped.current) { dropped.current = false; setDraft(activeScope ? useViewStore.getState().query : ""); return; }
          setDraft(event.currentTarget.value); settle(event.currentTarget.value);
        }}
        placeholder={placeholder}
        aria-label={label}
        className={cn("h-control-sm w-full min-w-0 border-0 bg-transparent px-0.5 py-px text-sm text-ink outline-none", compact && "h-6 text-xs")}
      />
      {!compact && showShortcut && activeScope && <span data-search-shortcut className="flex-none text-xs whitespace-nowrap text-soft narrow:hidden">{commandKey()}K</span>}
    </label>
  );
}
