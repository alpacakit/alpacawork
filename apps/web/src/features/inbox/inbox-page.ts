import { useLayoutEffect } from "react";

/**
 * Names the screen's form on <html> (`data-inbox-page`) while it is shown, before its first paint, for the rules of
 * what lies outside it: the tokens on the document root and the parts portaled to <body> (system.css). An attribute,
 * not `html:has([data-inbox])`: a rule under such a `:has()` restyles the whole page on every change anywhere in it.
 */
export function useInboxPage(form: "sheet" | "columns") {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.inboxPage = form;
    return () => { if (root.dataset.inboxPage === form) delete root.dataset.inboxPage; };
  }, [form]);
}
