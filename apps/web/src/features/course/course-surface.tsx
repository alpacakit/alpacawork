import { useSyncExternalStore, type CSSProperties } from "react";
import { columnMeasures } from "@/features/inbox/column-fit";
import { defineLazySurface } from "@/lib/lazy-surface";
import { cn } from "@/lib/utils";
import { useCourse, type CourseState } from "./course-state";

/** The measures of the columns beside it, which they take on <main>. */
export const COURSE_MEASURES = { "--desk-gutter": columnMeasures["--desk-gutter"], "--layout-strip-w": columnMeasures["--layout-strip-w"] } as CSSProperties;

/** A window with no room for the contents beside the app's own two columns: while the app shows, they are a strip. */
const TIGHT = "(width < 1000px)";
export const useTight = () => useSyncExternalStore(changed => {
  const media = matchMedia(TIGHT);
  media.addEventListener("change", changed);
  return () => media.removeEventListener("change", changed);
}, () => matchMedia(TIGHT).matches);
export const isStrip = (state: CourseState, tight: boolean) => !state.reading && (state.folded || tight);

/** The empty column How to use will stand in, from the first frame, so nothing beside it moves as it arrives. */
export function CourseRoom() {
  const state = useCourse(), tight = useTight();
  if (!state) return null;
  const strip = isStrip(state, tight);
  return <div aria-hidden="true" data-course-pane data-course-contents={strip ? undefined : ""} data-course-strip={strip ? "" : undefined} style={COURSE_MEASURES}
    className={cn("surface-list flex-none", strip ? "w-(--layout-strip-w)" : "w-(--layout-course-w)")} />;
}

export const courseSurface = defineLazySurface(() => import("./Course"), module => module.Course, <CourseRoom />);
