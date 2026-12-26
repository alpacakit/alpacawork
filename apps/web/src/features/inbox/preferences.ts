import { deviceValue, jsonCodec } from "@/lib/device-storage";

const pinned = jsonCodec((value) => typeof value === "boolean" ? value : null);

/** Whether the person keeps the Overview open beside the desk. */
export const overviewPin = deviceValue("alpacawork.inbox.rightPinned", pinned, false);

export const pixels = {
  read(raw: string) {
    const length = Number(raw);
    return Number.isFinite(length) && length > 0 ? length : null;
  },
  write: (length: number | null) => String(length),
};
