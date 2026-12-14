import { useLayoutEffect } from "react";

/**
 * Marks <html> with the inbox screen being shown (its columns on a computer, its sheet on a phone) and, on a computer,
 * how its rail stands. Rules for the whole page, what is portaled to <body> included, read these marks: a rule that
 * asked the page with :has() would be checked again, with every element it styles, on each change anywhere in it.
 */
export function useInboxPage(page: "columns" | "sheet", railMode?: "pinned" | "hover") {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.inboxPage = page;
    if (railMode) root.dataset.inboxRailMode = railMode;
    return () => {
      delete root.dataset.inboxPage;
      delete root.dataset.inboxRailMode;
    };
  }, [page, railMode]);
}
