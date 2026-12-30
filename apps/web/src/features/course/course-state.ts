import { defineLazySurface } from "@/lib/lazy-surface";
import { deviceValue, jsonCodec, useDeviceValue } from "@/lib/device-storage";

/**
 * How to use, open beside the app on a computer: the page of it the person is on (a guide's ID, or `roles`), whether
 * that page is read (it covers the app) or tried (the app shows), and whether its contents are folded to a strip. Null:
 * closed, which draws, reads and loads nothing.
 */
export type CourseState = { page: string | null; reading: boolean; folded: boolean };

export const courseState = deviceValue<CourseState | null>("alpacawork.course", jsonCodec<CourseState | null>(value => {
  if (typeof value !== "object" || value === null) return null;
  const { page, reading, folded } = value as Partial<CourseState>;
  return { page: typeof page === "string" ? page : null, reading: reading === true, folded: folded === true };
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
export const foldCourse = (folded: boolean) => {
  const now = courseState.get();
  if (now) courseState.set({ ...now, folded });
};
export const closeCourse = () => { courseState.remove(); };

export const courseSurface = defineLazySurface(() => import("./Course"), module => module.Course);
