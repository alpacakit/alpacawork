import type { ReactNode } from "react";
import { desktopShell } from "@/lib/desktop-shell";
import { cn } from "@/lib/utils";

export const onMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

/** A shortcut as the interface names it: with ⌘ on a Mac, Ctrl elsewhere. */
export const shortcutLabel = (key: string | number, shift = false) =>
  onMac() ? `⌘${shift ? "⇧" : ""}${key}` : `Ctrl+${shift ? "Shift+" : ""}${key}`;

/** The key that closes the tab shown; none in a browser, which closes its own tab with it. */
export const closeTabShortcut = () =>
  desktopShell() || matchMedia("(display-mode: standalone)").matches ? shortcutLabel("W") : undefined;

/** The key at the end of a menu's row. A phone's menu names none. */
export const MenuKey = ({ children, className }: { children: ReactNode; className?: string }) =>
  <kbd className={cn("flex-none font-sans text-xs font-normal text-soft narrow:hidden", className)}>{children}</kbd>;
