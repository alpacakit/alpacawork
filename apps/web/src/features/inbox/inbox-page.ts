import { useInsertionEffect } from "react";

const flagCounts = new Map<string, number>();

/**
 * Names the screen's form on <html> (`data-inbox-page`) while it is shown, before any part of it measures itself, for
 * the rules of what lies outside it: the tokens on the document root and the parts portaled to <body> (system.css). An
 * attribute, not `html:has([data-inbox])`: a rule under such a `:has()` restyles the whole page on every change in it.
 *
 * When a columns screen passes `rail`, it also mirrors `data-inbox-page-rail` on <html> so root tokens can read it
 * without `html:has(...)` or colliding with `[data-inbox-rail-mode]` inside the page.
 */
export function useInboxPage(form: "sheet" | "columns", rail?: "hover" | "pinned") {
  // Before layout effects: the parts inside measure themselves in theirs, and the sizes they read come from these rules.
  useInsertionEffect(() => {
    const root = document.documentElement;
    root.dataset.inboxPage = form;
    return () => { if (root.dataset.inboxPage === form) delete root.dataset.inboxPage; };
  }, [form]);
  useInsertionEffect(() => {
    if (!rail) return;
    const root = document.documentElement;
    root.dataset.inboxPageRail = rail;
    return () => { if (root.dataset.inboxPageRail === rail) delete root.dataset.inboxPageRail; };
  }, [rail]);
}

/**
 * Reference-counted boolean flag on <html> under the `data-page-*` root namespace, synchronized before layout effects
 * so CSS reads `html[data-page-...]` instead of scanning descendants with `html:has(...)` without ever colliding with
 * element selectors inside the document. Reference counting keeps the flag active across mount/unmount handoffs.
 */
export function usePageFlag(attribute: `data-page-${string}`, active = true) {
  useInsertionEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    const next = (flagCounts.get(attribute) ?? 0) + 1;
    flagCounts.set(attribute, next);
    if (!root.hasAttribute(attribute)) root.setAttribute(attribute, "");
    return () => {
      const remaining = (flagCounts.get(attribute) ?? 1) - 1;
      if (remaining <= 0) {
        flagCounts.delete(attribute);
        root.removeAttribute(attribute);
      } else {
        flagCounts.set(attribute, remaining);
      }
    };
  }, [attribute, active]);
}
