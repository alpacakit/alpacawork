export const desktopWorkspaceChannels = {
  openSettings: "workspace:open-settings",
  appearance: "workspace:appearance",
  readAppearance: "workspace:read-appearance",
  readLeaveRisk: "workspace:read-leave-risk",
} as const;

export type DesktopLeave = "close" | "reload" | "switch";

export interface DesktopWorkspaceBridge {
  openConnectionSettings(): Promise<void>;
  registerLeaveCheck(check: (action: DesktopLeave) => boolean): () => void;
}
