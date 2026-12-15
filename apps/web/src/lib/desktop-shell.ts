declare global {
  interface Window {
    alpacaworkDesktop?: {
      openConnectionSettings(): Promise<void>;
    };
  }
}

export const desktopShell = () => typeof window === "undefined" ? undefined : window.alpacaworkDesktop;
