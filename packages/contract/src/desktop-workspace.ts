import type { UiLocale } from '@alpacawork/core/ui-language';
import type { PushPayload } from './push-contract.js';

export const desktopWorkspaceChannels = {
  bootstrap: "workspace:bootstrap",
  openSettings: "workspace:open-settings",
  appearance: "workspace:appearance",
  readAppearance: "workspace:read-appearance",
  openNotification: "workspace:open-notification",
  showNotification: "workspace:show-notification",
  readLeaveRisk: "workspace:read-leave-risk",
} as const;

export type DesktopLeave = "close" | "reload" | "switch";

export type DesktopAppearance = { language: UiLocale; theme: 'system' | 'light' | 'dark' };
export interface DesktopWorkspaceBridge {
  setupAppearance?: DesktopAppearance;
  notifications?: {
    token: string;
    openedAt: number;
    deviceName: string;
    show(payload: PushPayload): Promise<void>;
    onOpen(open: (path: string) => void): () => void;
  };
  openConnectionSettings(): Promise<void>;
  registerLeaveCheck(check: (action: DesktopLeave) => boolean): () => void;
}
