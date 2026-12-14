import { useEffect, useState } from "react";
import { failedAddress } from "./failed-address";

export type LazyModuleHandle<T> = {
  /** Loads the module once and caches it; clears the in-flight slot on failure so a later attempt retries. */
  load: (again?: string) => Promise<T>;
  /** Returns the loaded module synchronously when already in memory. */
  peek: () => T | undefined;
};

/**
 * One owner for cached dynamic module loading and retry-after-failure across deferred modules and surfaces.
 * Kept UI-free so data-layer modules can defer schemas without depending on UI components.
 */
export function defineLazyModule<T>(
  importer: () => Promise<T>,
  accept?: (mod: T) => boolean,
): LazyModuleHandle<T> {
  let resolved: T | undefined;
  let pending: Promise<T> | null = null;
  let failedUrl: string | undefined;
  let retrySeq = 0;

  const load = (again?: string): Promise<T> => {
    if (resolved !== undefined) return Promise.resolve(resolved);
    if (!again && pending) return pending;

    const retryUrl = again ?? (failedUrl ? `${failedUrl}?again=${Date.now()}-${++retrySeq}` : undefined);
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
        pending = null;
        failedUrl = undefined;
        return mod;
      },
      (error) => {
        if (pending === request) pending = null;
        const address = failedAddress(error);
        if (address) failedUrl = address.split("?")[0];
        throw error;
      },
    );

    pending = request;
    return request;
  };

  return { load, peek: () => resolved };
}

/**
 * React hook for a deferred module that renders its own inline loading/failure UI (such as AnalysisLayers
 * and defineLazySurface). URL cache-busting on retry is owned solely by `defineLazyModule`.
 */
export function useLazyModule<T>(handle: LazyModuleHandle<T>) {
  const [mod, setMod] = useState<T | undefined>(() => handle.peek());
  const [attempt, setAttempt] = useState<{ count: number; failure?: unknown }>({ count: 0 });

  useEffect(() => {
    if (mod !== undefined || "failure" in attempt) return;
    let live = true;
    handle.load().then(
      (next) => { if (live) setMod(next); },
      (failure) => { if (live) setAttempt({ count: attempt.count, failure }); },
    );
    return () => { live = false; };
  }, [handle, mod, attempt]);

  const retry = () => {
    setAttempt((prev) => ({ count: prev.count + 1 }));
  };

  return { mod, failure: attempt.failure, retry };
}
