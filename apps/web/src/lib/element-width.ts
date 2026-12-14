import { useLayoutEffect, useRef, useState, type RefObject } from "react";

export type WidthSource = "content-box" | "client" | "offset";

export interface WidthBucketOptions {
  /** Whether the element should currently be observed. Defaults to true. */
  active?: boolean;
  /** Which box metric to measure. Defaults to "content-box". */
  source?: WidthSource;
  /** Ignore 0px measurements (e.g. unmounted or not yet laid out). Defaults to false. */
  ignoreZero?: boolean;
  /** Width passed to `classify` before the first measurement. Defaults to 0. */
  initialWidth?: number;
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

/**
 * Observe an element's width and store only the discrete bucket returned by `classify` in React state.
 * Raw pixel widths stay out of state, so resizes within the same bucket (compared via `Object.is`) do not
 * trigger a re-render.
 */
export function useWidthBucket<T>(
  ref: RefObject<HTMLElement | null>,
  classify: (width: number) => T,
  options: WidthBucketOptions = {},
): T {
  const { active = true, source = "content-box", ignoreZero = false, initialWidth = 0 } = options;
  const classifyRef = useRef(classify);
  classifyRef.current = classify;
  const lastWidthRef = useRef<number | null>(null);
  const [bucket, setBucket] = useState<T>(() => classify(initialWidth));

  useLayoutEffect(() => {
    const element = ref.current;
    if (!active || !element) return;

    const update = (entry?: ResizeObserverEntry) => {
      const measured = measureWidth(element, source, entry);
      if (ignoreZero && !(measured > 0)) return;
      lastWidthRef.current = measured;
      const next = classifyRef.current(measured);
      setBucket((prev) => (Object.is(prev, next) ? prev : next));
    };

    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => update(entry));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, active, source, ignoreZero]);

  // Re-classify synchronously before paint when caller inputs change at an already-known width.
  useLayoutEffect(() => {
    if (!active || lastWidthRef.current === null) return;
    const next = classifyRef.current(lastWidthRef.current);
    setBucket((prev) => (Object.is(prev, next) ? prev : next));
  });

  return bucket;
}
