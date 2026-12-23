import { guardPinchZoom } from "@/lib/pinch-zoom";
import { followInput } from "@/state/input-mode";
import { setTheme } from "@/state/theme";

type DocumentPip = { requestWindow(options?: { width?: number; height?: number }): Promise<Window> };

/**
 * The browser's picture-in-picture windows for a page (Document Picture-in-Picture): Chrome and Edge on a computer,
 * on https or localhost. Safari, Firefox and phones have none, and then there is nothing to move into one.
 */
export function documentPip(): DocumentPip | null {
  return typeof window === "undefined" ? null : (window as Window & { documentPictureInPicture?: DocumentPip }).documentPictureInPicture ?? null;
}

/**
 * Document-root attributes that define the app's shared visual contract across every window: theme, language, input
 * modality, screen-form marker (`data-inbox-page`, under which `styles/layout.css` sets the `--layout-*` measures and
 * the screen's stylesheets scope their rules), and root inline custom properties.
 *
 * Main-window layout flags (such as `data-page-*`) belong only to the primary viewport and stay excluded by this
 * allowlist.
 */
const SHARED_ROOT_ATTRIBUTES = ["data-theme", "lang", "data-input", "data-inbox-page", "style"];

/**
 * Keeps an owned sub-window's `<html>` aligned with the primary document's shared visual root contract until the
 * returned cleanup disconnects the observer.
 */
function followDocumentRoot(source: HTMLElement, target: HTMLElement): () => void {
  const sync = () => {
    for (const name of SHARED_ROOT_ATTRIBUTES) {
      const value = source.getAttribute(name);
      if (value === null) target.removeAttribute(name);
      else if (name === "data-theme") setTheme(target.ownerDocument, value);
      else target.setAttribute(name, value);
    }
  };
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(source, { attributes: true, attributeFilter: SHARED_ROOT_ATTRIBUTES });
  return () => observer.disconnect();
}

/**
 * Opens a picture-in-picture window `size` big (only right after a press), dressed as the app: its styles, and its
 * shared visual root contract (`SHARED_ROOT_ATTRIBUTES`) kept the same while it is open. What is drawn in it is the
 * caller's; it closes with the app's window, or by its own close.
 */
export async function openPipWindow(size: { width: number; height: number }, title: string): Promise<Window> {
  const pip = await documentPip()!.requestWindow(size);
  const to = pip.document;
  to.title = title;
  // A computer's window, however narrow: the `narrow` sizes are a phone's (styles.css).
  to.body.dataset.surface = "pip";
  for (const sheet of document.styleSheets) to.head.append(copySheet(sheet, to));
  const stopRoot = followDocumentRoot(document.documentElement, to.documentElement);
  const unfollow = followInput(to);
  const unguard = guardPinchZoom(pip);
  pip.addEventListener("pagehide", () => { stopRoot(); unfollow(); unguard(); }, { once: true });
  return pip;
}

/** The app's rules as they are now (a sheet of this origin), or a link to the sheet's file. */
function copySheet(sheet: CSSStyleSheet, to: Document): HTMLElement {
  try {
    const style = to.createElement("style");
    style.textContent = [...sheet.cssRules].map(rule => rule.cssText).join("\n");
    if (sheet.media.mediaText) style.media = sheet.media.mediaText;
    return style;
  } catch {
    const link = to.createElement("link");
    link.rel = "stylesheet";
    link.href = sheet.href ?? "";
    return link;
  }
}
