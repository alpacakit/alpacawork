import { createContext, useContext, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { SheetGrip, useBottomSheet, type SheetControl } from "@/components/ui/bottom-sheet";
import { fingerMark, offerWhileFree, playSteps, sheetShowWay, SHOW_STEPS } from "@/lib/show-how";
import { setSheetShare, sheetShare, useSheetCover } from "@/state/sheets";
import { useDeviceValue } from "@/lib/device-storage";
import { useTaskActionSlot } from "@/features/coordinator/task-action-slot";
import { useNarrow } from "@/state/view-store";
import { unnameReader } from "./reader-copy";

/** The reader remembers its height, makes room in the list behind it, and offers the grip demonstration. */
export function useTaskSheet({ whole, onWhole, onAway, rising, on = true }: {
  whole: boolean; onWhole: (whole: boolean) => void; onAway: () => void; rising: boolean; on?: boolean;
}): SheetControl {
  const share = useDeviceValue(sheetShare);
  const control = useBottomSheet({ share, whole, onWhole, onRest: setSheetShare, onAway, rising, on, unname: unnameReaders });
  const { frame, motion, height } = control;
  useEffect(() => {
    if (!on || height === null) return;
    useSheetCover.setState({ height });
    return () => { useSheetCover.setState({ height: 0 }); };
  }, [height, on]);

  // Showing how its height is changed (show-how): held as a finger holds it, it grows (or, with no room over it,
  // shrinks) and comes back where it stands, a finger mark on its grip; then back at rest at the height kept, which it
  // never changes. Offered while no finger is on the sheet; withdrawn, and stopped if it plays, as the sheet goes or
  // stops being one.
  useEffect(() => {
    const el = frame.current;
    if (!on || !el) return;
    let playing: (() => void) | undefined;
    const withdraw = offerWhileFree("sheet", el, ended => {
      const grip = el.querySelector("[data-task-sheet-grip]");
      if (!grip) { ended(); return () => {}; }
      const hand = motion(), from = hand.shown(), way = sheetShowWay(from, innerHeight), finger = fingerMark();
      const bar = grip.getBoundingClientRect();
      hand.hold(from);
      const stop = playSteps(SHOW_STEPS.sheet, reach => {
        hand.follow(from + way * reach);
        finger.at(bar.left + bar.width / 2, bar.top + bar.height / 2 - way * reach);
      }, () => { finger.remove(); if (el.dataset.sheetHeld !== undefined) hand.stop(); playing = undefined; ended(); });
      playing = stop;
      return stop;
    });
    return () => { playing?.(); withdraw(); };
  }, [on, frame, motion]);

  return control;
}

/** The readers a sheet's copy carries down are no readers any more (reader-copy.ts): the one opened meanwhile is the only one found. */
const unnameReaders = (copy: HTMLElement) => copy.querySelectorAll<HTMLElement>("[data-reader-mode]").forEach(unnameReader);

/**
 * A surface covering the whole screen (the overlay, a phone's sheet pulled whole) leaves what it covers inert: Tab from
 * its last control goes round to its first (and Shift+Tab back), so the keyboard never leaves it until it closes. The
 * task's actions are the reader's own though drawn in the conversation's row over the input (TaskActions): they
 * come after its last control, and their keys come here through the reader.
 */
export function keepFocusInside(event: ReactKeyboardEvent<HTMLElement>) {
  const box = event.currentTarget, active = event.target as Element;
  // A key in the conversation's own window comes through the reader too; that window keeps its own round.
  if (event.key !== "Tab" || active.ownerDocument !== box.ownerDocument) return;
  const { element: slot, page } = useTaskActionSlot.getState();
  const inside = usableIn(box), actions = slot && page === box.ownerDocument ? usableIn(slot) : [];
  const all = [...inside, ...actions];
  const first = all[0], last = all.at(-1);
  if (!first || !last) return;
  const to = !event.shiftKey ? (active === last ? first : active === inside.at(-1) ? actions[0] : undefined)
    : (active === first ? last : active === actions[0] ? inside.at(-1) : undefined);
  if (to) { event.preventDefault(); to.focus(); }
}

const usableIn = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(
  'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
)].filter((control) => control.getClientRects().length > 0 && !control.closest("[inert]"));

/** The sheet a part stands in (the reader's, for its header's grip and whole-screen control), if any. */
export const SheetControlContext = createContext<(SheetControl & { whole: boolean }) | null>(null);
export const useSheetControl = () => useContext(SheetControlContext);

/** The grip of the sheet this stands in, if it stands in one. */
export function StandingGrip() {
  const control = useSheetControl();
  const { t } = useTranslation("reader");
  return control && <SheetGrip title={t("sheet.grip")} />;
}

/**
 * The sheet's own surface: a card at the top edge, as wide as the screen and so not rounded (a pane reaching both sides,
 * tokens.css), and edge to edge once whole; held by a finger it keeps its top edge and shadow, whole or not, so a
 * sheet pulled down from the whole screen has them as it moves. It is one layer, as a computer's
 * window is: what stands raised inside it (its reading header) stays inside it, under what lies over the surface (a
 * still copy of it fading away, the swipe's stamp).
 */
export const SHEET_SURFACE = "absolute inset-0 isolate flex flex-col overflow-hidden border-t-hairline border-lit-line bg-lit shadow-float [[data-whole]:not([data-sheet-held])>&]:border-transparent [[data-whole]:not([data-sheet-held])>&]:shadow-none";

/**
 * While the sheet is up, a press on nothing behind it (on the page, not inside the sheet, not a row, a link, a button
 * or a field) takes it away. What is over the page (a menu, a dialog and their backdrops, the coordinator's card) is
 * not behind it: a press there is that surface's own.
 */
export function useCloseOnPressBehind(on: boolean, frame: RefObject<HTMLElement | null>, close: () => void) {
  const narrow = useNarrow();
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!on || !narrow) return;
    const press = (event: MouseEvent) => {
      const at = event.target;
      if (!(at instanceof Element) || frame.current?.contains(at) || !at.closest("[data-page]")) return;
      if (at.closest("button, a, input, textarea, select, label, summary, [role=button], [role=dialog], [role=menu], [contenteditable=true], [data-task-reference], [data-slot=sheet], [data-coordinator-card]")) return;
      latest.current();
    };
    document.addEventListener("click", press, true);
    return () => document.removeEventListener("click", press, true);
  }, [on, narrow, frame]);
}
