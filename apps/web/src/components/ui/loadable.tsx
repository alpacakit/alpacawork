import { i18n } from "@alpacawork/i18n";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useOfflineShown } from "@/data/reach";
import { Message, type MessageSize } from "./message";
import { describeProblem, issueText, problemText } from "@/features/forms/problem-text";
import { ApiError } from "@/data/client";
import { lazyModuleFailure, reloadPage } from "@/lib/lazy-module";
import { LazyFailureView } from "@/lib/lazy-surface";
import { PLACEHOLDER_WAIT_MS, RegionSkeleton, useHoldsOpening, WaitFrom, type SkeletonShape } from "./skeleton";
import { useSurfaceReveal } from "./preserved-surface";
import { cn } from "@/lib/utils";

/**
 * One wait policy for an initial resource or a missing part: fast reads never flash a placeholder. `pending` may name
 * what is waited for: the wait then counts afresh when another thing is waited for, unless it has already run out.
 * `began`: when the wait this one is the rest of began, asked as this one starts (nothing: it starts now).
 */
export function useWaited(pending: boolean | string, wait = PLACEHOLDER_WAIT_MS, began?: () => number | undefined) {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!pending) { setWaited(false); return; }
    const from = began?.();
    const timer = setTimeout(() => setWaited(true), from === undefined ? wait : Math.max(0, from + wait - performance.now()));
    return () => clearTimeout(timer);
  }, [pending, wait, began]);
  return !!pending && waited;
}

/** How long the last answer stands as it was while another is read, before it is dimmed. */
const DIM_WAIT_MS = 200;

/** The class of what still shows the last answer while another is read: dimmed once that takes time. */
export const useDimmed = (waiting: boolean) => useWaited(waiting, DIM_WAIT_MS) ? "opacity-50" : undefined;

/**
 * How long an opened tab waits to be drawn whole: past this, it is drawn as its parts arrive. Its reads follow one
 * another, so it is longer than the wait of one read.
 */
export const TAB_WAIT_MS = 700;

/**
 * Whether what a tab shows has been waited for long enough to be drawn as it is. The whole of one opening is one wait,
 * counted from when the tab was opened (WaitFrom), however many of its parts ask; a later wait in it is its own.
 */
export function useTabWaited(pending: boolean | string) {
  return useWaited(pending, TAB_WAIT_MS, useContext(WaitFrom));
}

/**
 * A place that goes on from one thing to another keeps what it could last draw until the wait for the next one runs out
 * (useWaited). `ready` is what it can draw now (null while it cannot), `keyOf` names what that is of and `key` what the
 * place is on. `kept` is null once the wait ran out (`waited`): the next one's placeholder takes its place then, at full
 * (RegionSkeleton's `standing`). `busy`: what is
 * held is of another thing than the place is on. `drop`: nothing more is coming, so nothing is kept. `wait`: how long.
 */
export function useKeptWhileWaiting<T>(ready: T | null, key: string, keyOf: (value: T) => string, { drop = false, wait }: { drop?: boolean; wait?: number } = {}) {
  const held = useRef(ready);
  if (ready !== null) held.current = ready;
  else if (drop) held.current = null;
  const busy = ready === null && held.current !== null && keyOf(held.current) !== key;
  const waited = useWaited(busy && key, wait);
  return { kept: waited ? null : held.current, held: held.current, busy, waited };
}

/**
 * A still missing part of an otherwise readable region; retained content is never replaced by this wait. With `waitFrom`
 * the part is the rest of a wait already under way, shown on that wait's time (RegionSkeleton).
 */
export function PendingRegion({ pending, shape, waitFrom }: { pending: boolean; shape: SkeletonShape; waitFrom?: number }) {
  const waited = useWaited(pending && waitFrom === undefined);
  useHoldsOpening(pending);
  if (pending && waitFrom !== undefined) return <RegionSkeleton shape={shape} waitFrom={waitFrom} />;
  return waited ? <RegionSkeleton shape={shape} /> : null;
}

type Query<T> = { data: T | undefined; isPending: boolean; isError: boolean; isFetching: boolean;
  isPlaceholderData?: boolean; error: Error | null; refetch: () => unknown };

/**
 * The one way a read that failed is said where its content was to be: what could not be read (`what`, the place's own
 * words, when the failure alone does not say it), the failure in the person's words (problemText), what is shown
 * meanwhile (`note`), and asking again. A read is a state of its place, not a one-time result, so it is not a toast
 * (lib/notify.ts); its cause is recorded once by the query cache (data/query-client.ts). Every list, reader, file,
 * search and settings place that cannot read says it this way.
 */
/** A reading surface may reselect its saved position before any explicit acquisition retry. */
export const ReadRetryContext = createContext<(() => void) | null>(null);

/** `disabled`: the retry can't start now (the same read, or another answer, is already awaited from here or elsewhere). */
export function ReadFailure({ error, what, note, retry, disabled, className, size = "line" }: {
  error?: unknown; what?: string; note?: string; retry?: () => unknown; disabled?: boolean; className?: string; size?: MessageSize;
}) {
  const { t } = useTranslation();
  const reselect = useContext(ReadRetryContext);
  const lazy = lazyModuleFailure(error);
  if (lazy) {
    return <LazyFailureView
      failure={lazy}
      retry={retry ? () => { reselect?.(); return retry(); } : undefined}
      reload={reloadPage}
      disabled={disabled}
      size={size}
      className={className}
    />;
  }
  // Under a retry the failure's own "try again" is the button: only serve's reason (what is wrong) is said, and the place's note.
  // Without the place's own words the failure's words are the heading.
  const reason = error === undefined ? undefined : readFailureReason(error, !what ? "standalone" : retry ? "detail" : "full");
  const why = [reason, note].filter(Boolean).join(" ");
  return <Message data-read-failure tone="error" size={size} className={className} title={what ?? why} description={what ? why || undefined : undefined}
    action={retry && { label: t("retry"), disabled, run: () => { reselect?.(); return retry(); } }} />;
}

/** A standalone message must name the failed read. Under a heading, omit retry advice when the button provides it. */
export function readFailureReason(error: unknown, mode: "detail" | "full" | "standalone" = "detail"): string {
  // A server-side validation fault concerns the data being read, not fields the reader can edit.
  if (error instanceof ApiError && error.code === "unavailable" && error.reason?.kind === "validation_error")
    return i18n.t(mode === "standalone" ? "read.invalidDataStandalone" : "read.invalidData");
  if (mode !== "detail") return problemText(error);
  const issues = error instanceof ApiError ? error.issues.map(issueText) : [];
  return issues.length ? issues.join(" ") : describeProblem(error).detail;
}

/** An unacquired region is explicit; it never masquerades as a successful empty read. */
export function ReadNote({ kind, className, children }: { kind: "absent"; className?: string; children?: ReactNode }) {
  const { t } = useTranslation();
  // While the feed is still opening nothing is out of reach yet; what is not held is on its way (the progress line).
  if (!useOfflineShown()) return null;
  return <Message data-read-note={kind} live tone="info" icon="offline" size="line" className={className} title={children ?? t("read.absent")} />;
}

/**
 * A read's failure and asking again. A first refetch clears the query's error at once, so the failure (and its pressed
 * button) is kept until that read settles rather than giving way to the wait. `readKey`: the read it is for, when one
 * place reads another resource next.
 */
export function useReadFailure(query: Pick<Query<unknown>, "isError" | "error" | "refetch">, readKey?: string) {
  const [retry, setRetry] = useState<{ readKey: string | undefined; error: Error | null } | null>(null);
  const retained = retry?.readKey === readKey ? retry : null;
  const error = query.isError ? query.error : retained?.error ?? null;
  return { failed: query.isError || retained !== null, error, retry: async () => {
    const attempt = { readKey, error };
    setRetry(attempt);
    try { await query.refetch(); }
    finally { setRetry(current => current === attempt ? null : current); }
  } };
}

/** Only a region that waited for its first content enters. Revealing a preserved region does not replay its entrance. */
export function useReadAppearance(ready: boolean, key?: string) {
  const reveal = useSurfaceReveal();
  const [state, setState] = useState(() => ({ key, shown: ready, enteredAt: null as number | null }));
  if (state.key !== key) setState({ key, shown: ready, enteredAt: null });
  else if (!state.shown && ready) setState({ key, shown: true, enteredAt: reveal });
  else if (!ready && state.enteredAt !== null) setState({ ...state, enteredAt: null });
  return {
    // The pass that takes up another key is drawn again, but what it says is already of that key.
    shown: state.key === key ? state.shown || ready : ready,
    className: state.enteredAt === reveal ? "motion-safe:animate-read-appearance" : undefined,
  };
}

/** Initial wait, refresh, error and empty content use one timing and recovery policy. */
export function Loadable<T>({ query, skeleton, empty, children, readKey, initialPending = false, waitOver = false, unwrapped = false }: {
  query: Query<T>; skeleton: ReactNode; empty: ReactNode; children: (data: T) => ReactNode;
  /** The current read when the same region is reused for another resource. */
  readKey?: string;
  /** Other reads required to display the region as a whole on its first appearance. */
  initialPending?: boolean;
  /** The wait for this read ran out before the region took it up (useKeptWhileWaiting): its placeholder stands at once. */
  waitOver?: boolean;
  unwrapped?: boolean;
}) {
  const appearance = useReadAppearance(query.data !== undefined && !query.isPlaceholderData && !initialPending, readKey);
  const pending = initialPending && !appearance.shown;
  const failure = useReadFailure(query, readKey);
  const failed = !pending && query.data === undefined && failure.failed;
  const missing = pending || query.data === undefined && query.isPending && !failed;
  // A wait under 150ms shows nothing; a longer one shows the skeleton, whose blocks come in slowly (`animate-placeholder`)
  // so a read that ends as they come is hardly seen. What arrives is drawn at once: the skeleton never holds it back.
  const waited = useWaited(missing);
  useHoldsOpening(missing);
  const dim = useDimmed(!!query.isPlaceholderData && query.isFetching);
  if (failed) return <ReadFailure size="region" error={failure.error} retry={failure.retry} />;
  if (missing && (waited || waitOver)) return <>{skeleton}</>;
  if (pending || query.data === undefined) return null;
  const content = children(query.data);
  if (unwrapped && !dim) return <>{content || empty}</>;
  return <div className={cn(appearance.className, dim)}>{content || empty}</div>;
}
