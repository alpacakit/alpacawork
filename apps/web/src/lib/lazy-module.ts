import { useCallback, useEffect, useRef, useState } from "react";
import { failedAddress } from "./failed-address";

export type LazyModuleRecovery = "retry" | "reload";

export type LazyModuleFailure = {
  error: unknown;
  recovery: LazyModuleRecovery;
};

const lazyModuleFailures = new WeakMap<object, LazyModuleFailure>();

/** Returns the lazy-module failure state owned by `defineLazyModule`, or undefined for non-lazy errors. */
export function lazyModuleFailure(error: unknown): LazyModuleFailure | undefined {
  return typeof error === "object" && error !== null ? lazyModuleFailures.get(error) : undefined;
}

export type LazyModuleHandle<T> = {
  /** Loads the module once and caches it; allows one `?again=` retry before requiring a page reload. */
  load: (again?: string) => Promise<T>;
  /** Speculatively loads the module in advance without rejecting or counting failures against user-visible recovery. */
  preload: () => Promise<T | undefined>;
  /** Returns the loaded module synchronously when already in memory. */
  peek: () => T | undefined;
  /** Returns the latest failure and whether retrying in-place or reloading the page is required. */
  failure: () => LazyModuleFailure | undefined;
  /** Subscribes to module load completion so callers can react when an in-flight load or preload finishes. */
  subscribe: (listener: (mod: T) => void) => () => void;
};

/**
 * One owner for cached dynamic module loading and failure recovery across deferred modules and surfaces.
 *
 * A browser's ES Module Map remembers failed fetches by URL. When an entry chunk fails once, retrying with
 * `?again=` fetches a fresh URL and recovers. When a statically imported shared chunk fails, `?again=` on
 * the entry chunk still resolves the cached failed shared chunk URL, so the second attempt fails too.
 * Distinguishing first failure (`retry`) from failed retry (`reload`) here gives every caller one rule.
 */
export function defineLazyModule<T>(
  importer: () => Promise<T>,
  accept?: (mod: T) => boolean,
): LazyModuleHandle<T> {
  let resolved: T | undefined;
  let pending: Promise<T> | null = null;
  let pendingUserVisible = false;
  let failedUrl: string | undefined;
  let preloadFailed = false;
  let lastFailure: LazyModuleFailure | undefined;
  let retrySeq = 0;
  const listeners = new Set<(mod: T) => void>();

  const start = (userVisible: boolean, again?: string): Promise<T> => {
    if (resolved !== undefined) return Promise.resolve(resolved);
    if (!again && pending) {
      if (userVisible) pendingUserVisible = true;
      return pending;
    }
    if (!again && lastFailure?.recovery === "reload") return Promise.reject(lastFailure.error);

    const isRetry = userVisible && (again !== undefined || lastFailure !== undefined);
    const retryUrl = again ?? (failedUrl ? `${failedUrl}?again=${Date.now()}-${++retrySeq}` : undefined);
    pendingUserVisible = userVisible;
    const request = (async (): Promise<T> => {
      if (retryUrl) {
        const retried = (await import(/* @vite-ignore */ retryUrl)) as T;
        if (!accept || accept(retried)) return retried;
        const entry = await importer();
        if (accept(entry)) return entry;
        throw new Error("Loaded module did not provide the expected export");
      }
      return importer();
    })().then(
      (mod) => {
        resolved = mod;
        if (pending === request) {
          pending = null;
          pendingUserVisible = false;
        }
        failedUrl = undefined;
        preloadFailed = false;
        lastFailure = undefined;
        for (const listener of [...listeners]) listener(mod);
        return mod;
      },
      (error) => {
        const wasUserVisible = pending === request ? pendingUserVisible : userVisible;
        if (pending === request) {
          pending = null;
          pendingUserVisible = false;
        }
        if (resolved !== undefined) throw error;
        const address = failedAddress(error);
        if (address) failedUrl = address.split("?")[0];
        // Speculative preload failures remember the failed URL for a fresh `?again=` fetch on real open,
        // without consuming the user-visible Retry step.
        if (!wasUserVisible) {
          preloadFailed = true;
          throw error;
        }
        const recovery: LazyModuleRecovery = isRetry ? "reload" : "retry";
        const failure: LazyModuleFailure = { error, recovery };
        lastFailure = failure;
        if (typeof error === "object" && error !== null) {
          lazyModuleFailures.set(error, failure);
        }
        throw error;
      },
    );

    pending = request;
    return request;
  };

  const load = (again?: string): Promise<T> => start(true, again);

  const preload = (): Promise<T | undefined> => {
    if (resolved !== undefined) return Promise.resolve(resolved);
    if (preloadFailed || lastFailure !== undefined) return Promise.resolve(undefined);
    return start(false).catch(() => undefined);
  };

  const subscribe = (listener: (mod: T) => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };

  return { load, preload, peek: () => resolved, failure: () => lastFailure, subscribe };
}

export const reloadPage = () => {
  window.location.reload();
};

/**
 * React hook for a deferred module that renders its own inline loading/failure UI (such as AnalysisLayers,
 * defineLazySurface, and DeferredLabelEditor). Pass `{ enabled: false }` to defer loading until activated.
 * URL cache-busting and reload escalation are owned solely by `defineLazyModule`.
 */
export function useLazyModule<T>(handle: LazyModuleHandle<T>, options?: { enabled?: boolean }) {
  const enabled = options?.enabled ?? true;
  const [mod, setMod] = useState<T | undefined>(() => (enabled ? handle.peek() : undefined));
  const [failure, setFailure] = useState<LazyModuleFailure | undefined>(() => {
    const prior = handle.failure();
    return prior?.recovery === "reload" ? prior : undefined;
  });
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!enabled || mod !== undefined || failure !== undefined) return;
    const cached = handle.peek();
    if (cached !== undefined) {
      setMod(cached);
      return;
    }
    let live = true;
    handle.load().then(
      (next) => {
        if (live) {
          setFailure(undefined);
          setMod(next);
        }
      },
      (error) => {
        if (live) setFailure(lazyModuleFailure(error) ?? handle.failure() ?? { error, recovery: "reload" });
      },
    );
    return () => { live = false; };
  }, [enabled, handle, mod, failure]);

  const retry = useCallback(
    () =>
      handle.load().then(
        (next) => {
          if (!mounted.current) return;
          setFailure(undefined);
          setMod(next);
        },
        (error) => {
          if (!mounted.current) return;
          setFailure(lazyModuleFailure(error) ?? handle.failure() ?? { error, recovery: "reload" });
        },
      ),
    [handle],
  );

  return { mod, failure, retry, reload: reloadPage };
}
