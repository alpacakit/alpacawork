import { deviceValue, jsonCodec } from "@/lib/device-storage";
import { defaultLayout, slots, type DeskLayout } from "./desk-layout";
import { fixedKinds, kindNames, type Slot } from "./tab-kinds";

const isSlot = (value: unknown): value is Slot => slots.some((slot) => slot === value);
const validNumber = (value: unknown, max: number) => value === null
  || typeof value === "number" && Number.isFinite(value) && value > 0 && value <= max;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object";

export const deskLayout = deviceValue("alpacawork.inbox.deskLayout", jsonCodec<DeskLayout>((value) => {
  if (!record(value)) return null;
  const { home, fixedOrder, split, maximized } = value;
  if (!record(home) || !kindNames.every((kind) => home[kind] === undefined || isSlot(home[kind]))) return null;
  if (!Array.isArray(fixedOrder)) return null;
  if (!record(split) || !validNumber(split.center, 1) || !validNumber(split.right, 1)) return null;
  if (maximized !== undefined && maximized !== null && !isSlot(maximized)) return null;
  const defaults = defaultLayout();
  for (const kind of kindNames) if (isSlot(home[kind])) defaults.home[kind] = home[kind];
  const order = [...new Set([...fixedOrder, ...fixedKinds])].filter((kind) => fixedKinds.includes(kind));
  return { home: defaults.home, fixedOrder: order, split: split as DeskLayout["split"], maximized: isSlot(maximized) ? maximized : null };
}), defaultLayout());
