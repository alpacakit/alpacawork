import { useSyncExternalStore } from "react";
import { deviceValue, jsonCodec } from "@/lib/device-storage";
import { givenOver, takeUncovered } from "@/lib/history";

/**
 * How to use, open beside the app on a computer: the page of it the person is on (a guide's ID, or `roles`), whether
 * that page is read (it covers the app) or tried (the app shows), and whether its contents are folded to a strip. Null:
 * closed, which draws, reads and loads nothing.
 */
export type CourseState = { page: string | null; reading: boolean; folded: boolean };

const codec = jsonCodec<CourseState | null>(value => {
  if (typeof value !== "object" || value === null) return null;
  const { page, reading, folded } = value as Partial<CourseState>;
  return { page: typeof page === "string" ? page : null, reading: reading === true, folded: folded === true };
});
/** As last left on this browser: what a browser tab opened anew begins with. */
const lastLeft = deviceValue<CourseState | null>("alpacawork.course", codec, null);
/** Each browser tab's own from its start on, loaded again too: a page opened or closed in one never changes another. */
const TAB_KEY = "alpacawork.course.tab";
/** Closed is kept as such ("null"). What a tab cannot keep must not come back as an older one: it starts as a new tab. */
function keepOwn(own: CourseState | null) {
  try { sessionStorage.setItem(TAB_KEY, codec.write(own)); }
  catch { try { sessionStorage.removeItem(TAB_KEY); } catch { /* No storage at all: it holds for this visit. */ } }
  return own;
}
function begin() {
  try {
    const own = sessionStorage.getItem(TAB_KEY);
    if (own !== null) return codec.read(own);
  } catch { /* Not readable: as in a new tab. */ }
  return keepOwn(lastLeft.get());
}
let state: CourseState | null | undefined;
const listeners = new Set<() => void>();
export const courseState = {
  get: () => state === undefined ? state = begin() : state,
  set: (next: CourseState | null) => {
    state = keepOwn(next);
    if (next) lastLeft.set(next); else lastLeft.remove();
    listeners.forEach(listener => listener());
  },
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
};
export const useCourse = () => useSyncExternalStore(courseState.subscribe, courseState.get, courseState.get);

/** Opens How to use at `page`, or where it was left: with none, its own next one to go on to. */
export const openCourse = (page?: string) =>
  courseState.set({ page: page ?? courseState.get()?.page ?? null, reading: true, folded: false });
/**
 * Back to the app, the contents staying beside it. Every move to a place in the app does so too (`leaveSettings` and
 * opening the settings, state/dialog-store.ts), so what was asked for is never left under the page.
 */
export const showApp = () => {
  const now = courseState.get();
  if (now?.reading) courseState.set({ ...now, reading: false });
};
/** Opens a place in the app; from a page being read, coming back from it, by its × or the browser's Back, shows the page again. */
export const openFromPage = (open: () => void) => {
  const now = courseState.get();
  showApp();
  givenOver(now?.reading ? { page: now.page } : null, open);
};
/** The browser went back to a step a place was opened from: the page read there is read again, unless How to use was closed. */
export const cameToStep = () => {
  const over = takeUncovered();
  if (over && courseState.get()) openCourse(over.page ?? undefined);
};
export const foldCourse = (folded: boolean) => {
  const now = courseState.get();
  if (now) courseState.set({ ...now, folded });
};
export const closeCourse = () => { courseState.set(null); };
