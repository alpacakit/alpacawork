import { create } from "zustand";
import { deviceValue } from "@/lib/device-storage";
import { SHEET_SHARE_RANGE } from "@/lib/sheet-motion";

/**
 * On a phone the reader is a sheet from the bottom: the same one sheet whatever it shows, a task named in it
 * showing in it as the reader's next step. It stands at the share of the screen the person last left it at,
 * kept on this device; pulled to the top it is the whole screen until it is let down again (the reader's `whole`).
 */
/** At first a sheet stands at two thirds of the screen. */
export const FIRST_SHARE = 2 / 3;
export const sheetShare = deviceValue("alpacawork.sheetHeight", {
  read: (raw) => { const value = Number(raw); return value >= SHEET_SHARE_RANGE[0] && value <= SHEET_SHARE_RANGE[1] ? value : null; },
  write: String,
}, FIRST_SHARE);

export function setSheetShare(share: number) {
  sheetShare.set(Math.min(SHEET_SHARE_RANGE[1], Math.max(SHEET_SHARE_RANGE[0], share)));
}

/**
 * The height a phone's checklist sheet was last left at, kept on this device: apart from the reader's, so changing one
 * does not move the other. Empty until it is first moved (the sheet opens at the reader's height then).
 */
export const checklistSheetShare = deviceValue<number | null>("alpacawork.checklistSheetHeight", {
  read: (raw) => { const value = Number(raw); return value >= SHEET_SHARE_RANGE[0] && value <= SHEET_SHARE_RANGE[1] ? value : null; },
  write: String,
}, null);

export function setChecklistSheetShare(share: number) {
  checklistSheetShare.set(Math.min(SHEET_SHARE_RANGE[1], Math.max(SHEET_SHARE_RANGE[0], share)));
}

/** How much of the list's scrollport the current task sheet covers. */
export const useSheetCover = create<{ height: number }>(() => ({ height: 0 }));
