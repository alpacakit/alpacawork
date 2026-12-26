import { createContext, Suspense, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { hashKey, useInfiniteQuery, useQuery, useQueryClient, type InfiniteData, type Query, type QueryClient, type QueryKey,
  type UseInfiniteQueryOptions, type UseQueryOptions } from "@tanstack/react-query";
import { useOfflineShown } from "@/data/reach";
import { readQuery } from "@/data/read-model";
import { AnalysisReadVisibility, justFailed, useAnalysisLiveReads } from "./live";
import type { CompareFilters, Span } from "./place";
import { Waiting } from "./today";

/**
 * How the analysis goes from one choice (days, filters, a step of time) to the next. What is drawn from answers is drawn
 * for the new choice in a render of its own (`useDeferredValue`), and every read met in it that has no answer yet makes
 * that render wait (`ReadPart`), however deep it stands and whatever put it there. Until the last has come the screen
 * stays as it was drawn; then all of it changes at once. The controls read the choice as it is now, so they answer at once.
 */
type Choice = { project: string | null; span: Span; filters: CompareFilters };
/** `changing`: whether what is being drawn is for another choice than the one on screen (not when nothing is yet). `at`: when it was made. */
type Change = { changing: () => boolean; started: Set<Query>; at: number };
const Changing = createContext<Change | null>(null);
const ChosenNow = createContext<Choice | null>(null);

/** Everything drawn for one choice: `children` is given the one to draw, which follows the one made once all it needs is read. */
export function Swap<T extends Choice>({ choice, children }: { choice: T; children: (shown: T) => ReactNode }) {
  const client = useQueryClient();
  // A choice made anew with the same values is no other choice.
  const chosen = JSON.stringify(choice), now = useMemo(() => ({ choice, at: Date.now() }), [chosen]);
  const shown = useDeferredValue(now);
  const drawn = useRef<typeof now | null>(null);
  useLayoutEffect(() => { drawn.current = shown; }, [shown]);
  const [started] = useState(() => new Set<Query>());
  const change = useMemo(() => ({ changing: () => drawn.current !== null && drawn.current !== shown, started, at: shown.at }), [shown, started]);
  // Passed over for yet another choice, what was read for this one is waited for by nobody.
  useEffect(() => () => { for (const query of started) dropUnwatched(query); started.clear(); }, [client, now, started]);
  return <ChosenNow value={now.choice}><Waiting value={shown !== now}><Changing value={change}>
    <Suspense fallback={null}>{children(shown.choice)}</Suspense>
  </Changing></Waiting></ChosenNow>;
}

/** What is chosen now, for a control: what it is set to answers the press, not the numbers still to come. */
export function useChosenNow() {
  const choice = useContext(ChosenNow);
  if (!choice) throw new Error("The analysis has no choice here");
  return choice;
}

const dropUnwatched = (query: Query | undefined) => {
  if (query && !query.getObserversCount() && query.state.fetchStatus !== "idle") void query.cancel({ revert: true });
};

const waits = new WeakMap<Query, Promise<void>>();
/** Starts the read, where nothing has, and tells when it is over, whether it was answered or failed. */
function reading(client: QueryClient, query: Query): Promise<void> {
  const held = waits.get(query);
  if (held) return held;
  // An effect would start it only once it is drawn, which waits for it.
  if (query.state.fetchStatus === "idle") query.fetch().catch(() => {});
  const wait = new Promise<void>(resolve => {
    const stop = client.getQueryCache().subscribe(event => {
      if (event.query !== query || event.type !== "removed" && query.state.fetchStatus !== "idle") return;
      stop(); waits.delete(query); resolve();
    });
  });
  waits.set(query, wait);
  return wait;
}

/** A read of the analysis: `wait` until its answer for a new choice comes, `behind` while it still stands for the choice before. */
export type Reading = { wait: Promise<void> | null; behind: boolean };

type Asked<O> = { options: O; hash: string; enabled: boolean };
/** What to ask, one render behind what was asked for: the answer on screen stands in the render that takes the press. */
function useAsked<O extends { queryKey: QueryKey }>(options: O, enabled: boolean) {
  const client = useQueryClient(), pressed = useContext(Changing)?.at;
  const hash = hashKey(options.queryKey);
  const now = useMemo<Asked<O>>(() => ({ options, hash, enabled }), [hash, enabled]);
  const asked = useDeferredValue(now);
  useEffect(() => () => dropUnwatched(readQuery(client, now.options.queryKey)), [client, hash]);
  const state = { enabled: (query: { state: Query["state"] }) => asked.enabled && !justFailed(query.state, pressed), staleTime: "static" as const };
  return { asked, state, behind: asked.hash !== hash };
}

/** The read with how it stands to the choice. It adds to the query's own result, which tells what of it was used. */
function useReading<T extends { data: unknown; isPlaceholderData: boolean; isError: boolean }, O extends { queryKey: QueryKey }>(
  result: T, { asked, behind }: { asked: Asked<O>; behind: boolean }): T & Reading {
  const client = useQueryClient(), change = useContext(Changing), offline = useOfflineShown();
  const drawn = useRef<string | null>(null);
  useLayoutEffect(() => { drawn.current = asked.hash; }, [asked.hash]);
  const waited = asked.enabled && !offline && !result.isError && (result.data === undefined || result.isPlaceholderData)
    && (change?.changing() || drawn.current !== null && drawn.current !== asked.hash);
  const query = waited ? readQuery(client, asked.options.queryKey) : undefined;
  if (query) change?.started.add(query);
  return Object.create(result, { wait: { value: query ? reading(client, query) : null }, behind: { value: behind } });
}

/** One view, read while it is in sight; `near`: as its layer comes near instead (`useAnalysisLayer`, which refreshes it). */
export function useView<T>(options: UseQueryOptions<T, Error, T, any>, enabled = true, near = false) {
  const seen = useContext(AnalysisReadVisibility), read = useAsked(options, enabled && (near || seen));
  useAnalysisLiveReads(!near && read.asked.enabled, [read.asked.options.queryKey]);
  return useReading(useQuery({ ...read.asked.options, ...read.state }), read);
}

/** Rows read a page at a time, as `useView`. */
export function usePages<T>(options: UseInfiniteQueryOptions<T, Error, InfiniteData<T>, any, string | null>, enabled = true) {
  const read = useAsked(options, useContext(AnalysisReadVisibility) && enabled);
  useAnalysisLiveReads(read.asked.enabled, [read.asked.options.queryKey]);
  return useReading(useInfiniteQuery({ ...read.asked.options, ...read.state }), read);
}

/**
 * Holds the render it stands in until each of the reads is over. The promise is thrown, as React Query's own suspending
 * reads do, not given to `use`: that could go on from this very place once the answer came, leaving what stands around it
 * drawn from the last one.
 */
export function WaitFor({ reads }: { reads: readonly Partial<Reading>[] }) {
  for (const { wait } of reads) if (wait) throw wait;
  return null;
}
