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
/** A share of the screen a sheet may be left at, rounded into its range (the one rule every kept height follows). */
export const clampShare = (share: number) => Math.min(SHEET_SHARE_RANGE[1], Math.max(SHEET_SHARE_RANGE[0], share));
/** The shares a sheet keeps on this device: the same validation for the reader's and the checklist's. */
const shareCodec = {
  read: (raw: string) => { const value = Number(raw); return value >= SHEET_SHARE_RANGE[0] && value <= SHEET_SHARE_RANGE[1] ? value : null; },
  write: String,
};
export const sheetShare = deviceValue("alpacawork.sheetHeight", shareCodec, FIRST_SHARE);

export function setSheetShare(share: number) {
  sheetShare.set(clampShare(share));
}

/**
 * The height a phone's checklist sheet was last left at, kept on this device: apart from the reader's, so changing one
 * does not move the other. Empty until it is first moved (the sheet opens at the reader's height then).
 */
export const checklistSheetShare = deviceValue<number | null>("alpacawork.checklistSheetHeight", shareCodec, null);

export function setChecklistSheetShare(share: number) {
  checklistSheetShare.set(clampShare(share));
}

/** How much of the list's scrollport the current task sheet covers. */
export const useSheetCover = create<{ height: number }>(() => ({ height: 0 }));
