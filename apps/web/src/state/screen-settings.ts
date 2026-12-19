import { deviceValue } from "@/lib/device-storage";
import { navigate, replaceStep } from "@/lib/history";

/** A smaller stage fits the window without overwriting the saved width. */
export const READER_MIN_WIDTH = 420;
/** The reader starts beside the list only when the narrowest reader leaves 480px. */
export const MIN_WORKSPACE_WIDTH = 480;
export const MIN_DOCK_VIEWPORT_WIDTH = READER_MIN_WIDTH + MIN_WORKSPACE_WIDTH;
/** One rule for whether a window fits beside its list or overlays it instead. */
export const canFitDock = (room: number) => room >= MIN_DOCK_VIEWPORT_WIDTH;
export function fitReaderWidth(width: number | null, room: number) {
  const wanted = width ?? Math.min(room * 0.38, 720);
  return Math.round(Math.max(READER_MIN_WIDTH, Math.min(wanted, room - MIN_WORKSPACE_WIDTH)));
}
export const SPEED_LANE = 92;

type ScreenKey = "project" | "task" | "tasks" | "tab" | "summary" | "path" | "q" | "set" | "event" | "image" | "view" | "theme" | "settings" | "trigger" | "from" | "to" | "by" | "hook" | "condition" | "action" | "result" | "face" | "automation" | "automationTab" | "automations" | "chKind" | "chTarget" | "chQ" | "chDay" | "chSeq" | "chView" | "span" | "list" | "measure" | "group" | "member" | "bin" | "model" | "effort" | "card" | "check" | "drill" | "drillTab" | "drillTask" | "drillCheck" | "drillMetric" | "drillCause" | "drillModel" | "drillEffort" | "drillSubjectMissing" | "drillFacet" | "drillBy" | "drillKey" | "drillDays" | "drillDecisionBy" | "drillDecisionCode" | "drillDecisionCause" | "drillDecisionAspect";

/** Last requested split width in px. Viewport constraints never write this preference. */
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
