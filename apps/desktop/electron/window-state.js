import { join } from 'node:path';
import { webAddress } from './connection.js';
import { readJson, writeJson } from './json-file.js';

function validBounds(value) {
  return !!value && ['x', 'y', 'width', 'height'].every(key => Number.isSafeInteger(value[key])) &&
    value.width > 0 && value.height > 0;
}

function fitBounds(bounds, displays, primary) {
  const overlap = ({ x, y, width, height }) =>
    Math.max(0, Math.min(x + width, bounds.x + bounds.width) - Math.max(x, bounds.x)) *
    Math.max(0, Math.min(y + height, bounds.y + bounds.height) - Math.max(y, bounds.y));
  const workArea = displays.reduce((best, { workArea }) => overlap(workArea) > overlap(best) ? workArea : best, primary);
  const width = Math.min(bounds.width, workArea.width);
  const height = Math.min(bounds.height, workArea.height);
  return {
    width,
    height,
    x: Math.min(Math.max(bounds.x, workArea.x), workArea.x + workArea.width - width),
    y: Math.min(Math.max(bounds.y, workArea.y), workArea.y + workArea.height - height),
  };
}

export function workspaceRestore(state, server, displays, primary) {
  if (!state) return { url: server };
  const url = webAddress(state.url);
  return {
    url: url?.origin === server.origin ? url : server,
    bounds: validBounds(state.bounds) ? fitBounds(state.bounds, displays, primary.workArea) : undefined,
  };
}

export function createWorkspaceRestoration() {
  let pending = null;
  return {
    read: () => pending,
    remember(state) {
      pending = state;
    },
    show(window, { connected, keepFocus, restore = pending }) {
      if (keepFocus || restore?.backgroundRestore) window.showInactive();
      else window.show();
      if (restore?.backgroundRestore && restore.minimized) window.minimize();
      if (connected) {
        pending = null;
      } else if (restore?.backgroundRestore) {
        // If the user opens the waiting window, the workspace should open in view.
        window.once('focus', () => {
          if (pending === restore) pending = { ...restore, backgroundRestore: false };
        });
      }
    },
  };
}

export function createWindowStateStore(userData) {
  const file = join(userData, 'window-state.json');
  return {
    save(state) {
      writeJson(file, state);
    },
    consume() {
      const saved = readJson(file);
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return null;
      const state = {
        bounds: validBounds(saved.bounds) ? saved.bounds : null,
        url: webAddress(saved.url)?.href ?? null,
        minimized: saved.minimized === true,
        backgroundRestore: saved.backgroundRestore === true,
      };
      if (state.backgroundRestore) writeJson(file, { ...state, backgroundRestore: false });
      return state;
    },
  };
}
