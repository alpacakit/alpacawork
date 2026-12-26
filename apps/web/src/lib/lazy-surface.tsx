import { createElement, useEffect, type ComponentProps, type ComponentType, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Message, type MessageSize } from "@/components/ui/message";
import { useHoldsOpening } from "@/components/ui/skeleton";
import {
  defineLazyModule,
  reloadPage,
  useLazyModule,
  type LazyModuleFailure,
  type LazyModuleHandle,
  type LazyModuleRecovery,
} from "./lazy-module";

export {
  defineLazyModule,
  useLazyModule,
  type LazyModuleFailure,
  type LazyModuleHandle,
  type LazyModuleRecovery,
};

export type LazyFailureActions = {
  retry: () => Promise<void>;
  reload: () => void;
};

/** Returns failure copy and button label matched to the recovery mode owned by `defineLazyModule`. */
export function useLazyFailureCopy(recovery: LazyModuleRecovery) {
  const { t } = useTranslation();
  return recovery === "reload"
    ? { message: t("lazy.reloadMessage"), actionLabel: t("lazy.reloadAction") }
    : { message: t("lazy.retryMessage"), actionLabel: t("retry") };
}

/** Shared inline failure view for deferred surfaces and modules; keeps text aligned with the working action. */
export function LazyFailureView({
  failure,
  retry,
  reload = reloadPage,
  disabled,
  size = "region",
  className,
}: {
  failure: LazyModuleFailure;
  retry?: () => unknown;
  reload?: () => void;
  disabled?: boolean;
  size?: MessageSize;
  className?: string;
}) {
  const { message, actionLabel } = useLazyFailureCopy(failure.recovery);
  const action = failure.recovery === "reload"
    ? { label: actionLabel, disabled, run: reload }
    : retry
      ? { label: actionLabel, disabled, run: retry }
      : undefined;
  return (
    <Message
      key={failure.recovery}
      data-read-failure
      data-lazy-recovery={failure.recovery}
      tone="error"
      size={size}
      className={className}
      title={message}
      action={action}
    />
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type LazySurfaceHandle<C extends ComponentType<any>> = {
  /** Renders synchronously once loaded, shows fallback while loading, or shows inline recovery UI on failure. */
  Surface: ComponentType<ComponentProps<C>>;
  /** Starts loading the chunk in advance without counting failures against user-visible recovery; safe to call repeatedly. */
  preload: () => Promise<C | undefined>;
  /** True once the surface module is already in memory. */
  loaded: () => boolean;
};

export type LazySurfaceOptions = {
  fallback?: ReactNode;
  renderFailure?: (failure: LazyModuleFailure, actions: LazyFailureActions) => ReactNode;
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
 * - Failed load: renders an explicit recovery UI inside the surface instead of throwing an uncaught error,
 *   offering Retry on a first failure and Reload page once a `?again=` retry also fails.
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
    const { mod, failure, retry, reload } = useLazyModule(handle);
    useHoldsOpening(mod === undefined && failure === undefined);
    if (mod !== undefined) return createElement(pick(mod), props);
    if (failure !== undefined) {
      return renderFailure
        ? renderFailure(failure, { retry, reload })
        : createElement(LazyFailureView, { size: "region", failure, retry, reload });
    }
    return fallback;
  };

  return {
    Surface,
    preload: () => handle.preload().then((mod) => (mod ? pick(mod) : undefined)),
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
