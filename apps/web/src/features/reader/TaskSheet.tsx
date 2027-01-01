import { createContext, useContext, useEffect, useMemo, useRef, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { BottomSheetFrame, SheetGrip, useBottomSheet, type SheetControl } from "@/components/ui/bottom-sheet";
import { usePageFlag } from "@/features/inbox/inbox-page";
import { setSheetShare, sheetShare, useSheetCover } from "@/state/sheets";
import { useDeviceValue } from "@/lib/device-storage";
import { useTaskActionSlot } from "@/features/coordinator/task-action-slot";
import { useNarrow } from "@/state/view-store";
import { unnameReader } from "./reader-copy";

/** The sheet stays under the bar, at its whole height too. */
const MOST_HEIGHT = "calc(100dvh - var(--bar-h, 0px))";

/**
 * The one sheet of the phone's page (a task, an automation, the settings): the same at every height, whole only when
 * pulled to the top, always under the bar and behind the coordinator's input. It stands where a sheet was last left
 * unless it is told (`share`), and makes room in the list. A finger sliding it away, or a press on nothing behind it, closes it as × does.
 */
export function TaskSheet({ share: own, onShare, whole, onWhole, onClose, shows, returns, rising, on = true, children }: {
  /** The share of the screen it stands at below whole, where what it shows keeps its own. */
  share?: number; onShare?: (share: number) => void;
  whole: boolean; onWhole: (whole: boolean) => void;
  /** Closes what the sheet shows; false when it stays open (a question about its unsaved changes comes first). */
  onClose: () => boolean | void;
  /** What it shows, and whether closing that comes back to something else in it (useBottomSheet). */
  shows?: string; returns?: () => boolean;
  rising: boolean;
  /** Off, on a wide screen, the frame is no box of its own, so what it shows is the same element at every width. */
  on?: boolean;
  children: ReactNode;
}) {
  const last = useDeviceValue(sheetShare);
  const { frame, grip, toggleWhole, height } = useBottomSheet({ share: own ?? last, whole, onWhole, onRest: (share) => { const kept = setSheetShare(share); onShare?.(kept); }, onAway: onClose, shows, returns, rising, on, unname: unnameReaders });
  usePageFlag("data-page-reader-sheet", on);
  useCloseOnPressBehind(on && !whole, frame, onClose);
  useEffect(() => {
    if (!on || height === null) return;
    useSheetCover.setState({ height, whole });
    return () => { useSheetCover.setState({ height: 0, whole: false }); };
  }, [height, whole, on]);
  const control = useMemo(() => on ? { frame, grip, toggleWhole, whole } : null, [on, frame, grip, toggleWhole, whole]);
  return <SheetControlContext value={control}>
    <BottomSheetFrame ref={frame} whole={whole} on={on} data-task-sheet={on ? "" : undefined} style={on ? { zIndex: 20, maxHeight: MOST_HEIGHT, ...(height !== null && { "--sheet-rest": `min(${height}px, ${MOST_HEIGHT})` }) } as CSSProperties : undefined}>{children}</BottomSheetFrame>
  </SheetControlContext>;
}

/** The readers a sheet's copy carries down are no readers any more (reader-copy.ts): the one opened meanwhile is the only one found. */
const unnameReaders = (copy: HTMLElement) => copy.querySelectorAll<HTMLElement>("[data-reader-mode]").forEach(unnameReader);

/**
 * A whole sheet leaves the list inert. Its keyboard order runs through the sheet, the task actions drawn
 * above the input, and the input itself. Within each group the browser keeps its usual tab order.
 */
export function keepFocusInside(event: Pick<KeyboardEvent, "key" | "shiftKey" | "defaultPrevented" | "target" | "preventDefault">, workbench: HTMLElement, revealFoot?: () => void) {
  const active = event.target as Element;
  if (event.key !== "Tab" || event.defaultPrevented || !workbench.contains(active)) return;
  // The settings' sheet stands after the reader it hides.
  const sheet = [...workbench.querySelectorAll('[data-task-sheet]')].at(-1);
  if (!sheet) return;
  // Tab has already selected keyboard input. Restore the foot before collecting controls that can take focus.
  if (workbench.dataset.footAway === "hidden") revealFoot?.();
  const actions = useTaskActionSlot.getState().element;
  const composer = workbench.querySelector('[data-coordinator-card]');
  const groups = [sheet, actions, composer].flatMap(root => {
    const controls = root ? usableIn(root) : [];
    return controls.length ? [controls] : [];
  });
  const at = groups.findIndex(controls => (event.shiftKey ? controls[0] : controls.at(-1)) === active);
  if (at < 0) return;
  const next = groups[(at + (event.shiftKey ? -1 : 1) + groups.length) % groups.length]!;
  const to = event.shiftKey ? next.at(-1) : next[0];
  if (to) { event.preventDefault(); to.focus(); }
}

const usableIn = (root: Element) => [...root.querySelectorAll<HTMLElement>(
  'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [contenteditable="true"], [tabindex]:not([tabindex="-1"])',
)].filter((control) => control.getClientRects().length > 0 && !control.closest("[inert]"));

/** The sheet a part stands in (for its header's grip and whole-screen control), if any. */
const SheetControlContext = createContext<(SheetControl & { whole: boolean }) | null>(null);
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
export const SHEET_SURFACE = "absolute inset-0 isolate flex flex-col overflow-hidden border-t-hairline border-lit-line surface-sheet shadow-float [[data-whole]:not([data-sheet-held])>&]:border-transparent [[data-whole]:not([data-sheet-held])>&]:shadow-none";

/**
 * While the sheet is up, a press on nothing behind it (on the page, not inside the sheet, not a row, a link, a button
 * or a field) takes it away. What is over the page (a menu, a dialog and their backdrops, the coordinator's card) is
 * not behind it: a press there is that surface's own.
 */
export function useCloseOnPressBehind(on: boolean, frame: RefObject<HTMLElement | null>, close: () => unknown) {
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
