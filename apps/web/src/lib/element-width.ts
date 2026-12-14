import { useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";

export type WidthSource = "content-box" | "client" | "offset";

export interface WidthBucketOptions<T = unknown> {
  /** Whether the element should currently be observed. Defaults to true. */
  active?: boolean;
  /** Which box metric to measure. Defaults to "content-box". */
  source?: WidthSource;
  /** Ignore 0px measurements (e.g. unmounted or not yet laid out). Defaults to false. */
  ignoreZero?: boolean;
  /** Width passed to `classify` before the first measurement. Defaults to 0. */
  initialWidth?: number;
  /** Equality check for classified buckets. Defaults to `Object.is`. */
  equal?: (a: T, b: T) => boolean;
}

/** Measure an element's content-box inline size, excluding horizontal padding. */
export function contentWidth(element: HTMLElement): number {
  const style = getComputedStyle(element);
  return (
    element.getBoundingClientRect().width
    - (parseFloat(style.paddingLeft) || 0)
    - (parseFloat(style.paddingRight) || 0)
  );
}

function measureWidth(element: HTMLElement, source: WidthSource, entry?: ResizeObserverEntry): number {
  if (source === "offset") return element.offsetWidth;
  if (source === "client") return element.clientWidth;
  if (entry) return entry.contentRect.width;
  return contentWidth(element);
}

type WidthStore = {
  width: number;
  subscribe: (listener: () => void) => () => void;
  set: (width: number) => void;
};

function createWidthStore(initialWidth: number): WidthStore {
  const listeners = new Set<() => void>();
  const store: WidthStore = {
    width: initialWidth,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set(next) {
      if (Object.is(store.width, next)) return;
      store.width = next;
      for (const listener of listeners) listener();
    },
  };
  return store;
}

/**
 * Observe an element's width via an external width store and read only the discrete bucket returned by `classify`.
 * Raw pixel widths stay out of React state: resizes within the same bucket (per `equal`, default `Object.is`) keep the
 * snapshot identical and skip re-renders, while caller input changes re-classify synchronously during render.
 */
export function useWidthBucket<T>(
  ref: RefObject<HTMLElement | null>,
  classify: (width: number) => T,
  options: WidthBucketOptions<T> = {},
): T {
  const { active = true, source = "content-box", ignoreZero = false, initialWidth = 0, equal = Object.is } = options;
  const [store] = useState(() => createWidthStore(initialWidth));
  const cached = useRef<{ has: boolean; value: T }>({ has: false, value: undefined as T });

  // Measure before useSyncExternalStore's layout check so the initial width settles before paint.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!active || !element) return;

    const update = (entry?: ResizeObserverEntry) => {
      const measured = measureWidth(element, source, entry);
      if (ignoreZero && !(measured > 0)) return;
      store.set(measured);
    };

    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => update(entry));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, active, source, ignoreZero, store]);

  const read = (width: number): T => {
    const next = classify(width);
    if (cached.current.has && equal(cached.current.value, next)) return cached.current.value;
    cached.current = { has: true, value: next };
    return next;
  };

  return useSyncExternalStore(
    store.subscribe,
    () => read(store.width),
    () => read(initialWidth),
  );
}
