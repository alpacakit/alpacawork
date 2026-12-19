import { deviceValue, jsonCodec } from "@/lib/device-storage";

const pinned = jsonCodec((value) => typeof value === "boolean" ? value : null);
export const railPin = deviceValue("alpacawork.inbox.railPinned", pinned, false);

export const faceRightPin = (face: string) => deviceValue(`alpacawork.${face}.rightPinned`, pinned, true);
export const analysisRightPin = faceRightPin("analysis");

export const rightPin = deviceValue("alpacawork.inbox.rightPinned", pinned, true);

export const pixels = {
  read(raw: string) {
    const length = Number(raw);
    return Number.isFinite(length) && length > 0 ? length : null;
  },
  write: (length: number | null) => String(length),
};
