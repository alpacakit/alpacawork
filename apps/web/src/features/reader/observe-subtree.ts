/**
 * Shares a single `{ childList: true, subtree: true }` MutationObserver per root element
 * so multiple reader observers (e.g. reading position and sticky headings) never walk
 * the same subtree twice on every DOM update.
 */
type SubtreeListener = (records: MutationRecord[]) => void;

type Hub = {
  listeners: Set<SubtreeListener>;
  observer: MutationObserver;
};

const hubs = new WeakMap<HTMLElement, Hub>();

export function observeSubtree(root: HTMLElement, listener: SubtreeListener): () => void {
  let hub = hubs.get(root);
  if (!hub) {
    const listeners = new Set<SubtreeListener>();
    const observer = new MutationObserver(records => {
      for (const fn of [...listeners]) fn(records);
    });
    observer.observe(root, { childList: true, subtree: true });
    hub = { listeners, observer };
    hubs.set(root, hub);
  }
  hub.listeners.add(listener);
  return () => {
    hub.listeners.delete(listener);
    if (hub.listeners.size === 0) {
      hub.observer.disconnect();
      hubs.delete(root);
    }
  };
}
