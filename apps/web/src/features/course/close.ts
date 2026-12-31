import { useTranslation } from "react-i18next";
import { howItWorksShown } from "@/features/chrome/how-it-works";
import { leftPartway, putWalkthroughAside } from "@/features/guide/guide-state";
import { giveFocusBackLater } from "@/lib/focus-return";
import { notify } from "@/lib/notify";
import { closeCourse, courseState } from "./course-state";

export const CLOSED_TOAST = "course-closed";
/** Moves the focus on to the button that takes back what was pressed, once it is there. */
export const focusOn = (selector: string) => giveFocusBackLater(() => [...document.querySelectorAll(selector)]);

/**
 * Closes How to use and puts aside the walkthrough tried from it. Says where it is opened from again, and that it goes on
 * there where one is left partway, unless the person keeps it out of the menu, and takes both back.
 */
export function useCloseCourse() {
  const { t } = useTranslation(["chrome", "tree"]);
  return () => {
    const before = courseState.get(), goOn = putWalkthroughAside();
    closeCourse();
    focusOn("[data-project-trigger]");
    notify.info(t("course.closed"), { id: CLOSED_TOAST, detail: howItWorksShown.get() ? t(leftPartway() ? "course.closedResume" : "course.closedDetail") : undefined,
      action: { label: t("tree:guide.reopen"), run: () => { courseState.set(before); goOn?.(); focusOn("[data-course-fold], [data-course-unfold]"); } } });
  };
}
