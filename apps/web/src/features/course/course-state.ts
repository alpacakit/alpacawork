import { deviceValue, jsonCodec, useDeviceValue } from "@/lib/device-storage";
import { currentStepKey } from "@/lib/history";

/**
 * How to use, open beside the app on a computer: the page of it the person is on (a guide's ID, or `roles`), whether
 * that page is read (it covers the app) or tried (the app shows), and whether its contents are folded to a strip. Null:
 * closed, which draws, reads and loads nothing. `left`: the browser's step the page was read on, when a place was opened
 * from it (openFromPage).
 */
export type CourseState = { page: string | null; reading: boolean; folded: boolean; left?: string };

export const courseState = deviceValue<CourseState | null>("alpacawork.course", jsonCodec<CourseState | null>(value => {
  if (typeof value !== "object" || value === null) return null;
  const { page, reading, folded, left } = value as Partial<CourseState>;
  return { page: typeof page === "string" ? page : null, reading: reading === true, folded: folded === true, ...typeof left === "string" && { left } };
}), null);
export const useCourse = () => useDeviceValue(courseState);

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
  const from = courseState.get()?.reading ? currentStepKey() : null;
  showApp();
  open();
  const now = courseState.get();
  if (now && from && currentStepKey() !== from) courseState.set({ ...now, left: from });
};
/** The browser came to a step: the page a place was opened from there is read again. */
export const cameToStep = () => {
  const now = courseState.get();
  if (now?.left && now.left === currentStepKey()) openCourse(now.page ?? undefined);
};
/** What was opened from the page is left for something else in the app, so the page is not come back to. */
export const forgetPage = () => {
  const now = courseState.get();
  if (!now?.left) return;
  const { left: _, ...rest } = now;
  courseState.set(rest);
};
export const foldCourse = (folded: boolean) => {
  const now = courseState.get();
  if (now) courseState.set({ ...now, folded });
};
export const closeCourse = () => { courseState.remove(); };
