import { createContext, use, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { TaskChecklistView } from "@alpacawork/contract";
import { useWorkspaceInfo } from "@/data/queries";
import { turnResources, useKeptUp } from "@/data/turns";

type Item = TaskChecklistView["groups"][number]["items"][number];
type Event = Item["events"][number];
type Sent = Extract<Event, { kind: "ok" | "ng" }>;

/**
 * The Task's checklist as History last read it, for the records that tell what a request checked. null: History says
 * it has one, still being read (the records keep the room of what they will say of it); undefined: none, or not to be had.
 */
export const ChecklistOf = createContext<TaskChecklistView | null | undefined>(undefined);

/**
 * The Task's checklist as History reads it, kept up to `last` (the checklist's last event History says); not read
 * before History says it has one. Its line over History and the records that tell what a request checked share it.
 */
export function useChecklistRead(taskId: string, last: string | undefined) {
  const root = useWorkspaceInfo(info => info.root);
  const ready = last !== undefined;
  const read = useQuery({ ...turnResources.checklist(root, taskId, last ?? ""), enabled: ready });
  useKeptUp(read, read.data?.of, last, ready);
  return read;
}

/** The time a check is drawn as of: the record a request ended with (`at`), or now without it. */
export const asOf = (at?: string) => at === undefined ? Infinity : Date.parse(at);

/**
 * Where each item stood when a request ended (`at`: the record it ended with), each item in one place: passed in it, NG,
 * still to check, or passed before it and not checked again (`kept`). What was set aside, or added later, is in none.
 */
export type TurnChecks = { at: string; ok: Item[]; ng: Item[]; unchecked: Item[]; kept: Item[] };

/**
 * The event in effect on an item at `at` (inclusive; now, without it): its last one then that counted. An event the
 * server did not count (`uncounted`, from its foldChecklist) changed nothing, so the one before it still holds. Null
 * before it was added. Where a check stood, its results up to then and what its opened part leads with are all cut here.
 */
export function standingAt(item: Item, at?: string): Event | null {
  const until = asOf(at);
  let found: Event | null = null;
  for (const event of item.events) {
    if (Date.parse(event.at) > until) break;
    if (!event.uncounted) found = event;
  }
  return found;
}

export function turnChecks(list: TaskChecklistView, from: string, to: string): TurnChecks | null {
  const start = Date.parse(from);
  const found: TurnChecks = { at: to, ok: [], ng: [], unchecked: [], kept: [] };
  for (const group of list.groups) for (const item of group.items) {
    const event = standingAt(item, to);
    if (!event || event.kind === "excluded") continue;
    if (event.kind === "added" || event.kind === "reopened") found.unchecked.push(item);
    else if (event.kind === "ng") found.ng.push(item);
    else if (Date.parse(event.at) >= start) found.ok.push(item);
    else found.kept.push(item);
  }
  return found.ok.length + found.ng.length + found.unchecked.length + found.kept.length ? found : null;
}

export type CheckResult = { event: Sent; n: number | null; boundary: "reopened" | "afterNg" | null };

/** Number the accepted results and mark the first one after a recorded change of generation. */
export function checkResults(item: Item): CheckResult[] {
  const found: CheckResult[] = [];
  let n = 0;
  let previous: Event | undefined;
  for (const event of item.events) {
    if (event.kind === "ok" || event.kind === "ng") {
      let boundary: CheckResult["boundary"] = null;
      if (!event.uncounted && (previous?.kind === "reopened" || previous?.kind === "ng")
        && event.detail.version === previous.detail.version && event.detail.generation === previous.detail.generation + 1) {
        boundary = previous.kind === "reopened" ? "reopened" : "afterNg";
      }
      found.push({ event, n: event.uncounted ? null : ++n, boundary });
    }
    if (!event.uncounted) previous = event;
  }
  return found;
}

/** One result sent to an item, and how many times in a row: "NG ×2". */
export type Run = { kind: Sent["kind"]; n: number };
/** The results an item had by `at` (inclusive; all, without it), oldest first, each run of one result as one: NG, NG, OK is NG ×2 then OK. */
export function resultRuns(results: CheckResult[], at?: string): Run[] {
  const until = asOf(at), runs: Run[] = [];
  for (const { event, n } of results) {
    if (Date.parse(event.at) > until) break;
    if (n === null) continue;
    const last = runs.at(-1);
    if (last?.kind === event.kind) last.n++;
    else runs.push({ kind: event.kind, n: 1 });
  }
  return runs;
}

/** Only the record that ended a request reads its checks and reserves room for the count during the read. */
export function useTurnChecks(span: { from: string; to: string } | null) {
  const list = span ? use(ChecklistOf) : undefined;
  const from = span?.from, to = span?.to;
  const checks = useMemo(() => list && from !== undefined && to !== undefined ? turnChecks(list, from, to) : null, [list, from, to]);
  return { checks, checksHeld: list === null };
}
