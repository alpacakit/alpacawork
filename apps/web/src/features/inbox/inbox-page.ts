import { useInsertionEffect } from "react";

/**
 * Names the screen's form on <html> (`data-inbox-page`) while it is shown, before any part of it measures itself, for
 * the rules of what lies outside it: the tokens on the document root and the parts portaled to <body> (system.css). An
 * attribute, not `html:has([data-inbox])`: a rule under such a `:has()` restyles the whole page on every change in it.
 */
export function useInboxPage(form: "sheet" | "columns") {
  // Before layout effects: the parts inside measure themselves in theirs, and the sizes they read come from these rules.
  useInsertionEffect(() => {
    const root = document.documentElement;
    root.dataset.inboxPage = form;
    return () => { if (root.dataset.inboxPage === form) delete root.dataset.inboxPage; };
  }, [form]);
}
