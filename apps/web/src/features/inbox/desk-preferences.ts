import { deviceValue, jsonCodec } from "@/lib/device-storage";
import { defaultAnalysisLayout, defaultLayout, defaultResourceLayout, defaultSettingsLayout, slots, type DeskArrangement, type DeskLayout } from "./desk-layout";
import type { FaceDeskKind, Slot } from "./tab-kinds";

const isSlot = (value: unknown): value is Slot => slots.some((slot) => slot === value);
const validNumber = (value: unknown, max: number) => value === null
  || typeof value === "number" && Number.isFinite(value) && value > 0 && value <= max;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object";

function storedLayout(key: `alpacawork.${string}`, defaultsFor: () => DeskArrangement) {
  const codec = jsonCodec<DeskArrangement>((value) => {
    if (!record(value)) return null;
    const { home, fixedOrder, split, maximized } = value;
    if (!record(home)) return null;
    if (!Array.isArray(fixedOrder)) return null;
    if (!record(split) || !validNumber(split.center, 1) || !validNumber(split.right, 1)) return null;
    if (maximized !== undefined && maximized !== null && !isSlot(maximized)) return null;
    const defaults = defaultsFor();
    for (const kind of defaults.fixedOrder) if (isSlot(home[kind])) defaults.home[kind] = home[kind];
    const order = [...new Set([...fixedOrder, ...defaults.fixedOrder])].filter((kind) => defaults.fixedOrder.includes(kind));
    return { ...defaults, fixedOrder: order, split: split as DeskLayout["split"], maximized: isSlot(maximized) ? maximized : null };
  });
  return deviceValue(key, {
    read: codec.read,
    write: ({ home, fixedOrder, split, maximized }) => JSON.stringify({ home, fixedOrder, split, maximized }),
  }, defaultsFor());
}

export const deskLayout = storedLayout("alpacawork.inbox.deskLayout", defaultLayout);
export const settingsDeskLayout = storedLayout("alpacawork.settings.deskLayout", defaultSettingsLayout);
export const analysisDeskLayout = storedLayout("alpacawork.analysis.deskLayout", defaultAnalysisLayout);

export const resourceDeskLayout = (face: Exclude<FaceDeskKind, "analysis">) =>
  storedLayout(`alpacawork.${face}.deskLayout`, () => defaultResourceLayout(face));
