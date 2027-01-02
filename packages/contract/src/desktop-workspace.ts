import type { UiLocale } from '@alpacawork/core/ui-language';
import type { PushPayload } from './push-contract.js';

export const desktopWorkspaceChannels = {
  bootstrap: "workspace:bootstrap",
  openSettings: "workspace:open-settings",
  openUninstall: "workspace:open-uninstall",
  appearance: "workspace:appearance",
  readAppearance: "workspace:read-appearance",
  openNotification: "workspace:open-notification",
  showNotification: "workspace:show-notification",
  readLeaveRisk: "workspace:read-leave-risk",
  readUpdates: "workspace:read-updates",
  updatesChanged: "workspace:updates-changed",
  setAutomaticUpdates: "workspace:set-automatic-updates",
  checkUpdates: "workspace:check-updates",
  applyUpdate: "workspace:apply-update",
  openUpdateDownload: "workspace:open-update-download",
} as const;

export type DesktopLeave = "close" | "reload" | "switch";

export type DesktopUpdateFailureCode = "not-in-applications" | "signature" | "network" | "disk" | "other";

export type DesktopUpdatePhase =
  | { kind: "current" }
  | { kind: "checking" }
  | { kind: "downloading"; version: string }
  | { kind: "ready"; version: string; overdue: boolean; manualDownloadUrl: string | null }
  | { kind: "failed"; version: string | null; code: DesktopUpdateFailureCode };

export type DesktopUpdateState = {
  version: string;
  automatic: boolean;
  supportsAutoInstall: boolean;
  checkOverdue: boolean;
  phase: DesktopUpdatePhase;
};

export interface DesktopUpdatesBridge {
  read(): Promise<DesktopUpdateState>;
  subscribe(listener: (state: DesktopUpdateState) => void): () => void;
  setAutomatic(enabled: boolean): Promise<DesktopUpdateState>;
  check(): Promise<DesktopUpdateState>;
  applyNow(): Promise<void>;
  openDownload(): Promise<void>;
}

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
  openUninstall(): Promise<void>;
  registerLeaveCheck(check: (action: DesktopLeave) => boolean): () => void;
  updates: DesktopUpdatesBridge;
}
