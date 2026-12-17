import { useEffect, useId, useLayoutEffect } from "react";
import { create } from "zustand";
import { useDraftStore } from "@/features/forms/draft-store";

/** Work that would be lost if the page reloaded before its owner was done with it. */
export const useReloadHolds = create<{ holds: ReadonlySet<string>; hold: (key: string, on: boolean) => void }>((set) => ({
  holds: new Set(),
  hold: (key, on) => set(({ holds }) => {
    if (holds.has(key) === on) return {};
    const next = new Set(holds);
    if (on) next.add(key); else next.delete(key);
    return { holds: next };
  }),
}));

export function useHoldReload(editing: boolean) {
  const key = useId();
  const hold = useReloadHolds((state) => state.hold);
  useLayoutEffect(() => {
    hold(key, editing);
    return () => hold(key, false);
  }, [key, editing, hold]);
}

const INPUT_GRACE_MS = 5_000;
const TEXT_INPUTS = new Set(["text", "search", "tel", "url", "email", "password", "number"]);

function editable(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLInputElement) return TEXT_INPUTS.has(target.type) && !target.disabled && !target.readOnly;
  if (target instanceof HTMLTextAreaElement) return !target.disabled && !target.readOnly;
  const value = target.closest("[contenteditable]")?.getAttribute("contenteditable")?.toLowerCase();
  return value === "" || value === "true" || value === "plaintext-only";
}

/** Owns the short editing hold for the mounted workspace. Focus alone never takes a hold. */
export function useHoldRecentInput() {
  const key = useId();
  useEffect(() => {
    const { hold } = useReloadHolds.getState();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let composing = false;
    const extend = () => {
      hold(key, true);
      clearTimeout(timer);
      if (!composing) timer = setTimeout(() => hold(key, false), INPUT_GRACE_MS);
    };
    const typing = (event: KeyboardEvent) => {
      if (editable(event.target) && (event.key.length === 1 && !event.metaKey && (!event.ctrlKey || event.getModifierState("AltGraph"))
        || event.key === "Backspace" || event.key === "Delete" || event.key === "Enter")) extend();
    };
    const input = (event: Event) => { if (editable(event.target)) extend(); };
    const start = (event: CompositionEvent) => {
      if (!editable(event.target)) return;
      composing = true;
      extend();
    };
    const end = () => {
      if (!composing) return;
      composing = false;
      extend();
    };
    document.addEventListener("keydown", typing, true);
    document.addEventListener("input", input, true);
    document.addEventListener("compositionstart", start, true);
    document.addEventListener("compositionend", end, true);
    return () => {
      document.removeEventListener("keydown", typing, true);
      document.removeEventListener("input", input, true);
      document.removeEventListener("compositionstart", start, true);
      document.removeEventListener("compositionend", end, true);
      clearTimeout(timer);
      hold(key, false);
    };
  }, [key]);
}

export function hasVolatileDrafts({ unavailable, entries }: ReturnType<typeof useDraftStore.getState>): boolean {
  return unavailable && Object.keys(entries).length > 0;
}

export function hasWorkAtRisk(): boolean {
  return useReloadHolds.getState().holds.size > 0 || hasVolatileDrafts(useDraftStore.getState());
}
