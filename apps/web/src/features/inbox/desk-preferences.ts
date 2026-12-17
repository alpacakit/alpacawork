import { deviceValue, jsonCodec } from "@/lib/device-storage";
import { defaultLayout, slots, type DeskLayout } from "./desk-layout";
import { fixedKinds, kindNames, type Slot } from "./tab-kinds";

const isSlot = (value: unknown): value is Slot => slots.some((slot) => slot === value);
const validNumber = (value: unknown, max: number) => value === null
  || typeof value === "number" && Number.isFinite(value) && value > 0 && value <= max;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object";

export const deskLayout = deviceValue("alpacawork.inbox.deskLayout", jsonCodec<DeskLayout>((value) => {
  if (!record(value)) return null;
  const { home, fixedOrder, split, width, rightFolded } = value;
  if (!record(home) || !kindNames.every((kind) => isSlot(home[kind]))) return null;
  if (!Array.isArray(fixedOrder) || fixedOrder.length !== fixedKinds.length || !fixedKinds.every((kind) => fixedOrder.includes(kind))) return null;
  if (!record(split) || !validNumber(split.center, 1) || !validNumber(split.right, 1)) return null;
  if (!record(width) || !validNumber(width.left, Infinity) || !validNumber(width.right, Infinity)) return null;
  if (typeof rightFolded !== "boolean") return null;
  return value as DeskLayout;
}), defaultLayout());
