import type { DesktopUpdateState, DesktopUpdatesBridge, DesktopWorkspaceBridge } from "@alpacawork/contract/desktop-workspace";

export const desktopCurrent: DesktopUpdateState = {
  version: "0.2.0", automatic: true, supportsAutoInstall: true, checkOverdue: false, phase: { kind: "current" },
};

export function desktopBridge(updates: DesktopUpdatesBridge = {
  read: async () => desktopCurrent,
  subscribe: () => () => {},
  setAutomatic: async (automatic) => ({ ...desktopCurrent, automatic }),
  check: async () => desktopCurrent,
  applyNow: async () => {},
  openDownload: async () => {},
}): DesktopWorkspaceBridge {
  return { openConnectionSettings: async () => {}, openUninstall: async () => {}, registerLeaveCheck: () => () => {}, updates };
}
