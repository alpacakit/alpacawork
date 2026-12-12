import { deviceValue } from "@/lib/device-storage";
import { navigate, replaceStep } from "@/lib/history";

/** Docked reader geometry: used both when saving a drag and when fitting the current viewport.
 * A smaller screen only fits the view; it does not overwrite the saved preference.
 */
export const READER_MIN_WIDTH = 420;
/** The reader starts beside the list only when the narrowest reader leaves 480px. */
export const MIN_WORKSPACE_WIDTH = 480;
export const MIN_DOCK_VIEWPORT_WIDTH = READER_MIN_WIDTH + MIN_WORKSPACE_WIDTH;
/** One rule for whether a window fits beside its list or overlays it instead. */
export const canFitDock = (room: number) => room >= MIN_DOCK_VIEWPORT_WIDTH;
const MIN_VISIBLE_LIST_WIDTH = 144;
/** How far in from the screen's edge at `side` the strip a phone keeps there reaches (surfaces.css `--screen-*`), in pixels. */
export const screenEdge = (side: "top" | "right" | "foot" | "left") =>
  parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--screen-${side}`)) || 0;
/** The windows' margin (styles.css, Head line: `--spacing-window`), read where it is drawn. */
const windowGap = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--spacing-window"));
/** A docked window's margin from the screen's edge at `side`: the windows' margin inside that edge's strip (surfaces.css `--window-*`). */
export const windowMargin = (side: "left" | "right") => windowGap() + screenEdge(side);
/** What the margins take from the screen's width with a file or diff beside the reader: both edges and the gap between them. */
export const besideMargins = () => windowMargin("left") + windowGap() + windowMargin("right");
/** Keep one tenth of a wide screen visible; a small desktop still needs a usable list edge. */
export const maxDockedReaderWidth = (viewport: number) =>
  Math.max(READER_MIN_WIDTH, Math.round(viewport - windowMargin("right") - Math.max(viewport * 0.1, MIN_VISIBLE_LIST_WIDTH)));
/** The widest the docked reader goes while a diff or a file stands beside it: what leaves that place `least` (Workbench). */
export const readerWidthBeside = (viewport: number, least: number) => Math.max(READER_MIN_WIDTH, viewport - besideMargins() - least);
export function fitReaderWidth(width: number | null, viewport: number): number {
  return Math.max(READER_MIN_WIDTH, Math.min(width ?? Math.min(viewport * 0.38, 720), maxDockedReaderWidth(viewport)));
}
export const SPEED_LANE = 92;
/** Crossing the docked limit with the handle uses the same full-width state as the header button. */
export function draggedReaderWidth(clientX: number, viewport: number): number | "full" {
  const requested = Math.round(viewport - windowMargin("right") - clientX);
  return requested > maxDockedReaderWidth(viewport) ? "full" : fitReaderWidth(requested, viewport);
}

/** While the reader's edge is held (dragged), the list keeps the layout it had; it is laid out again once let go. */
const heldListeners = new Set<() => void>();
let edgeHeld = false;
export const readerEdgeHeld = {
  get: () => edgeHeld,
  set: (held: boolean) => { if (held === edgeHeld) return; edgeHeld = held; for (const notify of heldListeners) notify(); },
  subscribe: (notify: () => void) => { heldListeners.add(notify); return () => { heldListeners.delete(notify); }; },
};
let letGo = 0;
/**
 * The person changing the reader's width by its edge: held while the hand holds it (or for one change by the keys).
 * Let go, it stays held until the frame that lays out the last width has been drawn, so what stands beside the reader
 * (the coordinator) still reads that width as the person's.
 */
export function holdReaderEdge(held: boolean) {
  cancelAnimationFrame(letGo);
  if (held) { readerEdgeHeld.set(true); return; }
  letGo = requestAnimationFrame(() => { letGo = requestAnimationFrame(() => readerEdgeHeld.set(false)); });
}

type ScreenKey = "width" | "project" | "task" | "tab" | "path" | "q" | "set" | "event" | "image" | "view" | "theme" | "settings" | "trigger" | "from" | "to" | "by" | "hook" | "condition" | "action" | "result" | "face" | "automation" | "automationTab" | "automations" | "look" | "span" | "list" | "measure" | "group" | "member" | "bin" | "model" | "effort" | "card";

/** Last requested partial width in px. URL mode and viewport constraints never write this preference. */
export const readerWidth = deviceValue<number | null>("alpacawork.screen.width", {
  read: (raw) => /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) && Number(raw) >= READER_MIN_WIDTH ? Number(raw) : null,
  write: String,
}, null);

export const urlValue = (key: ScreenKey, url = new URL(location.href)) => url.searchParams.get(key);
export function setUrlValue(key: ScreenKey, value: string | null, url = new URL(location.href)): URL {
  if (value === null || value === "") url.searchParams.delete(key); else url.searchParams.set(key, value);
  return url;
}
/** Every task a URL names: the reader's and the list's starting point. */
export const addressesIn = (url: URL) => [urlValue("project", url), urlValue("task", url)].filter((address): address is string => !!address);
/** Links to a screen use the same key vocabulary without copying the current visit. */
export function screenLink(values: Partial<Record<ScreenKey, string>>): string {
  const url = new URL("/", location.href);
  for (const key of Object.keys(values) as ScreenKey[]) setUrlValue(key, values[key] ?? null, url);
  return `${url.pathname}${url.search}`;
}

/** Writes one value over the current step, in turn with every other change of the URL (lib/history.ts). */
export function writeUrlValue(key: ScreenKey, value: string | null) {
  navigate(() => replaceStep(history.state, setUrlValue(key, value)));
}
