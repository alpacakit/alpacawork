import type { DesktopWorkspaceBridge } from "@alpacawork/contract/desktop-workspace";

declare global {
  interface Window {
    alpacaworkDesktop?: DesktopWorkspaceBridge;
  }
}

export const desktopShell = () => typeof window === "undefined" ? undefined : window.alpacaworkDesktop;
