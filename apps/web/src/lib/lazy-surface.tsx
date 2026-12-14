import { createElement, lazy, Suspense, useEffect, useState, type ComponentProps, type ComponentType, type LazyExoticComponent, type ReactNode } from "react";
import { failedAddress } from "./failed-address";

export type LazyModuleHandle<T> = {
  /** Loads the module once and caches it; clears the in-flight slot on failure so a later attempt retries. */
  load: (again?: string) => Promise<T>;
  /** Returns the loaded module synchronously when already in memory. */
  peek: () => T | undefined;
};

/**
 * One owner for cached dynamic module loading and retry-after-failure across deferred surfaces.
 */
export function defineLazyModule<T>(importer: () => Promise<T>): LazyModuleHandle<T> {
  let resolved: T | undefined;
  let pending: Promise<T> | null = null;

  const load = (again?: string): Promise<T> => {
    if (resolved !== undefined) return Promise.resolve(resolved);
    if (!again && pending) return pending;
    const request = (again ? (import(/* @vite-ignore */ again) as Promise<T>) : importer()).then(
      (mod) => {
        resolved = mod;
        pending = null;
        return mod;
      },
      (error) => {
        if (pending === request) pending = null;
        throw error;
      },
    );
    pending = request;
    return request;
  };

  return { load, peek: () => resolved };
}

/**
 * React hook for a deferred module that renders its own inline loading/failure UI (such as AnalysisLayers).
 */
export function useLazyModule<T>(handle: LazyModuleHandle<T>) {
  const [mod, setMod] = useState<T | undefined>(() => handle.peek());
  const [attempt, setAttempt] = useState<{ again?: string; failure?: unknown }>({});

  useEffect(() => {
    if (mod !== undefined || "failure" in attempt) return;
    let live = true;
    handle.load(attempt.again).then(
      (next) => { if (live) setMod(next); },
      (failure) => { if (live) setAttempt({ ...attempt, failure }); },
    );
    return () => { live = false; };
  }, [handle, mod, attempt]);

  const retry = () => {
    const address = failedAddress(attempt.failure);
    // A dynamic import remembers a failure by URL. Ask at a fresh address or reload if the browser gave no address.
    if (!address) { location.reload(); return; }
    setAttempt({ again: `${address.split("?")[0]}?again=${Date.now()}` });
  };

  return { mod, failure: attempt.failure, retry };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type LazySurfaceHandle<C extends ComponentType<any>> = {
  /** Renders synchronously once loaded, or suspends with the surface's existing loading fallback. */
  Surface: ComponentType<ComponentProps<C>>;
  /** Starts loading the chunk in advance; safe to call repeatedly. */
  preload: () => Promise<C>;
  /** True once the surface module is already in memory. */
  loaded: () => boolean;
};

/**
 * One entry pattern for deferred UI surfaces:
 * - Already preloaded: renders synchronously without suspending (zero blank frame).
 * - Not yet loaded: delegates to React.lazy under Suspense with the surface's existing loading UI (default null).
 * - Failed load: drops the rejected Lazy wrapper so the next open retries cleanly.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function defineLazySurface<C extends ComponentType<any>>(
  importer: () => Promise<{ default: C }>,
  fallback: ReactNode = null,
): LazySurfaceHandle<C> {
  const handle = defineLazyModule(importer);
  let Lazy: LazyExoticComponent<C> | null = null;

  const getLazy = () => {
    if (!Lazy) {
      Lazy = lazy(() =>
        handle.load().catch((error) => {
          Lazy = null;
          throw error;
        }),
      );
    }
    return Lazy;
  };

  const Surface: ComponentType<ComponentProps<C>> = (props) => {
    // Keep one tree shape per mount so finishing the initial load never switches
    // <Suspense><Lazy /></Suspense> to <Component /> on a later rerender and remounts state.
    const [initial] = useState(() => ({ component: handle.peek()?.default }));
    if (initial.component) return createElement(initial.component, props);
    return createElement(Suspense, { fallback }, createElement(getLazy(), props));
  };

  return {
    Surface,
    preload: () => handle.load().then((mod) => mod.default),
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
