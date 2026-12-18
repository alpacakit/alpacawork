/** @returns {import('@alpacawork/contract/desktop-workspace').DesktopUpdatesBridge} */
export function createUpdatesBridge(ipc, channels) {
  return {
    read: () => ipc.invoke(channels.readUpdates),
    subscribe(listener) {
      const receive = (_event, state) => listener(state);
      ipc.on(channels.updatesChanged, receive);
      return () => ipc.removeListener(channels.updatesChanged, receive);
    },
    setAutomatic: enabled => ipc.invoke(channels.setAutomaticUpdates, enabled),
    check: () => ipc.invoke(channels.checkUpdates),
    applyNow: () => ipc.invoke(channels.applyUpdate),
    openDownload: () => ipc.invoke(channels.openUpdateDownload),
  };
}
