import { useLayoutEffect, useSyncExternalStore, useState } from "react";
import { usePersonalSettings } from "@/data/personal-settings";
import { urlValue } from "./screen-settings";

/** A visit-only URL override wins over the server preference and the OS. */
type Theme = "light" | "dark";

/** The applied document is authoritative, including a picture-in-picture surface. */
export const appliedTheme = (at: Document): Theme => at.documentElement.dataset.theme === "dark" ? "dark" : "light";
const surfaces = new WeakMap<Document, Set<() => void>>();

/**
 * Puts a theme on a document in one step, with no transitions (styles/motion.css): controls that fade their colours
 * would pass to the new ones each on its own time and stand blank against the new ground meanwhile.
 */
export function setTheme(at: Document, theme: string) {
  const root = at.documentElement;
  if (root.dataset.theme === theme) return;
  root.dataset.themeSwap = "";
  root.dataset.theme = theme;
  void root.offsetHeight; // the new colours are taken up while nothing transitions
  delete root.dataset.themeSwap;
}

/** One subscription per surface for readers of applied theme/CSS tokens, never one observer per image. */
export function subscribeAppliedTheme(at: Document, notify: () => void) {
  let listeners = surfaces.get(at);
  if (!listeners) {
    listeners = new Set();
    surfaces.set(at, listeners);
  }
  // The first subscriber owns the observers; the final unsubscribe disconnects them.
  if (!listeners.size) {
    const publish = () => { for (const listener of listeners!) listener(); };
    const observer = new at.defaultView!.MutationObserver(publish);
    observer.observe(at.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });
    observer.observe(at.head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["href", "media", "disabled"] });
    at.head.addEventListener("load", publish, true);
    const disconnect = () => { observer.disconnect(); at.head.removeEventListener("load", publish, true); };
    disposals.set(at, disconnect);
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) { disposals.get(at)?.(); disposals.delete(at); surfaces.delete(at); }
  };
}
const disposals = new WeakMap<Document, () => void>();

const system = matchMedia("(prefers-color-scheme: dark)");
const subscribe = (notify: () => void) => {
  system.addEventListener("change", notify);
  return () => system.removeEventListener("change", notify);
};

/** The saved theme the server started the page in; it stands until the settings are known to be no older, so a reload
 * does not flip. A "system" one is already resolved to the OS's by theme-start.js, which keeps the choice beside it. */
const served = document.documentElement.dataset.themeChoice ?? document.documentElement.dataset.theme;

function useThemeChoice(): Theme | "system" {
  const preference = usePersonalSettings((state) => state.appearance?.theme) ?? served;
  const [manual] = useState<Theme | null>(() => {
    const theme = urlValue("theme");
    return theme === "light" || theme === "dark" ? theme : null;
  });
  return manual ?? (preference === "light" || preference === "dark" ? preference : "system");
}

/** Keeps the page and browser chrome on the same CSS background. Mounted once, by the shell. */
export function useApplyTheme() {
  const choice = useThemeChoice();
  const dark = useSyncExternalStore(subscribe, () => system.matches);
  const theme = choice === "system" ? dark ? "dark" : "light" : choice;
  useLayoutEffect(() => {
    document.documentElement.dataset.themeChoice = choice;
    setTheme(document, theme);
    const background = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
    if (background) for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'))
      meta.content = background;
    document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-status-bar-style"]')
      ?.setAttribute("content", theme === "dark" ? "black" : "default");
  }, [choice, theme]);
}
