import { createContext, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { TaskChecklistView } from "@alpacawork/contract";
import { useWorkspaceInfo } from "@/data/queries";
import { turnResources, useKeptUp } from "@/data/turns";

type Item = TaskChecklistView["groups"][number]["items"][number];
type Event = Item["events"][number];
type Sent = Extract<Event, { kind: "ok" | "ng" }>;
/** An item with the result that set where it stood: when it was sent and what was said with it. */
export type Result = { item: Item; event: Sent };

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

/**
 * Where each item stood when a request ended (`at`: the record it ended with), each item in one place: passed in it, NG,
 * still to check, or passed before it and not checked again (`kept`, with the result that passed it). What was set
 * aside, or added later, is in none.
 */
export type TurnChecks = { at: string; ok: Result[]; ng: Result[]; unchecked: Item[]; kept: Result[] };

/**
 * The event in effect on an item at `at` (inclusive): its last one then that counted. An event the server did not count
 * (`uncounted`, from its foldChecklist) changed nothing, so the one before it still holds. Null before it was added.
 */
function standingAt(item: Item, at: number): Event | null {
  let found: Event | null = null;
  for (const event of item.events) {
    if (Date.parse(event.at) > at) break;
    if (!event.uncounted) found = event;
  }
  return found;
}

export function turnChecks(list: TaskChecklistView, from: string, to: string): TurnChecks | null {
  const start = Date.parse(from), end = Date.parse(to);
  const found: TurnChecks = { at: to, ok: [], ng: [], unchecked: [], kept: [] };
  for (const group of list.groups) for (const item of group.items) {
    const event = standingAt(item, end);
    if (!event || event.kind === "excluded") continue;
    if (event.kind === "added" || event.kind === "reopened") found.unchecked.push(item);
    else if (event.kind === "ng") found.ng.push({ item, event });
    else if (Date.parse(event.at) >= start) found.ok.push({ item, event });
    else found.kept.push({ item, event });
  }
  return found.ok.length + found.ng.length + found.unchecked.length + found.kept.length ? found : null;
}

/** One result sent to an item, and how many times in a row: "NG ×2". */
export type Run = { kind: Sent["kind"]; n: number };
/**
 * The results an item had by `at` (inclusive; all, without it), oldest first, each run of one result as one: NG, NG, OK
 * is NG ×2 then OK. One the server did not count changed nothing and is not among them.
 */
export function resultRuns(item: Item, at?: string): Run[] {
  const until = at === undefined ? Infinity : Date.parse(at), runs: Run[] = [];
  for (const event of item.events) {
    if (Date.parse(event.at) > until) break;
    if (event.uncounted || event.kind !== "ok" && event.kind !== "ng") continue;
    const last = runs.at(-1);
    if (last?.kind === event.kind) last.n++;
    else runs.push({ kind: event.kind, n: 1 });
  }
  return runs;
}

/** What the checklist said when a request ended; null without a checklist, or for a record that ended no request. */
export function useTurnChecks(list: TaskChecklistView | null | undefined, span: { from: string; to: string } | null): TurnChecks | null {
  const from = span?.from, to = span?.to;
  return useMemo(() => list && from !== undefined && to !== undefined ? turnChecks(list, from, to) : null, [list, from, to]);
}
