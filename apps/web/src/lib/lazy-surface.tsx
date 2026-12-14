import { createElement, useEffect, type ComponentProps, type ComponentType, type ReactNode } from "react";
import { ReadFailure } from "@/components/ui/loadable";
import { defineLazyModule, useLazyModule, type LazyModuleHandle } from "./lazy-module";

export { defineLazyModule, useLazyModule, type LazyModuleHandle };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type LazySurfaceHandle<C extends ComponentType<any>> = {
  /** Renders synchronously once loaded, shows fallback while loading, or shows inline retry UI on failure. */
  Surface: ComponentType<ComponentProps<C>>;
  /** Starts loading the chunk in advance; safe to call repeatedly. */
  preload: () => Promise<C>;
  /** True once the surface module is already in memory. */
  loaded: () => boolean;
};

export type LazySurfaceOptions = {
  fallback?: ReactNode;
  renderFailure?: (failure: unknown, retry: () => void) => ReactNode;
};

function isLazySurfaceOptions(value: ReactNode | LazySurfaceOptions | undefined): value is LazySurfaceOptions {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && !("$$typeof" in value)
    && ("fallback" in value || "renderFailure" in value);
}

/**
 * One entry pattern for deferred UI surfaces:
 * - Already preloaded: renders synchronously without flashing fallback (zero blank frame).
 * - Not yet loaded: renders the surface's fallback while loading, then mounts the component in place.
 * - Failed load: renders an explicit retryable failure UI (default ReadFailure) inside the surface instead of
 *   throwing an uncaught error, and retries through the same `?again=` mechanism as `useLazyModule`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function defineLazySurface<M, C extends ComponentType<any>>(
  importer: () => Promise<M>,
  pick: (mod: M) => C,
  options?: ReactNode | LazySurfaceOptions,
): LazySurfaceHandle<C> {
  const handle = defineLazyModule(importer, (mod) => typeof pick(mod) === "function");
  const fallback = isLazySurfaceOptions(options) ? options.fallback ?? null : (options ?? null);
  const renderFailure = isLazySurfaceOptions(options) ? options.renderFailure : undefined;

  const Surface: ComponentType<ComponentProps<C>> = (props) => {
    const { mod, failure, retry } = useLazyModule(handle);
    if (mod !== undefined) return createElement(pick(mod), props);
    if (failure !== undefined) {
      return renderFailure
        ? renderFailure(failure, retry)
        : createElement(ReadFailure, { size: "region", error: failure, retry });
    }
    return fallback;
  };

  return {
    Surface,
    preload: () => handle.load().then(pick),
    loaded: () => handle.peek() !== undefined,
  };
}

export type PreloadableSurface = {
  preload: () => Promise<unknown>;
  loaded: () => boolean;
};

function startPreload(surface: PreloadableSurface) {
  if (!surface.loaded()) void surface.preload().catch(() => {});
}

/**
 * Intent-based preloading props for controls that open a deferred surface (hover, focus, or press start).
 */
export function preloadOnIntent(surface: PreloadableSurface) {
  const trigger = () => startPreload(surface);
  return { onPointerEnter: trigger, onFocus: trigger, onPointerDown: trigger } as const;
}

/**
 * Preloads the deferred surfaces reachable from a menu or popup after its opening frame commits,
 * so touch users (who never hover) get preloaded surfaces without delaying the menu's own first frame.
 */
export function usePreloadWhenOpen(open: boolean, surfaces: readonly PreloadableSurface[]) {
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      for (const surface of surfaces) startPreload(surface);
    });
    return () => cancelAnimationFrame(frame);
  }, [open, surfaces]);
}
