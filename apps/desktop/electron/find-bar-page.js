import { contextBridge, ipcRenderer } from 'electron';
import { findBarChannels as channels } from './find-bar-channels.js';

contextBridge.exposeInMainWorld('alpacaworkFindBar', {
  ready: () => ipcRenderer.send(channels.ready),
  search: value => ipcRenderer.send(channels.search, value),
  step: forward => ipcRenderer.send(channels.step, forward),
  close: () => ipcRenderer.send(channels.close),
  onShow: listener => { ipcRenderer.on(channels.show, (_event, text) => listener(text)); },
  onResult: listener => { ipcRenderer.on(channels.result, (_event, result) => listener(result)); },
});
