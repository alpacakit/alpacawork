/** The desktop window injects this before the page runs. It is an affordance, not an authorization check. */
declare global {
  interface Window {
    alpacaworkDesktop?: {
      openConnectionSettings(locale: string): Promise<void>;
    };
  }
}

export const desktopShell = () => window.alpacaworkDesktop;
