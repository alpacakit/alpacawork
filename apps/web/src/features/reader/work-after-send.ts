import type { TaskHistoryWindowDTO, ControlRunDTO } from "@alpacawork/contract/control";
import { isWorking } from "@/domain/working";
import { scrollReport } from "./scroll-report";

type HistoryEvent = TaskHistoryWindowDTO["events"][number];
type Reveal = { taskId: string; messages: Set<string>; stop?: () => void };

// This belongs to the current reading session. A replayed outbox entry never asks the reader to move.
let reveal: Reveal | undefined;

export function expectWorkAfterSend(taskId: string | undefined, message: string) {
  if (taskId && reveal?.taskId === taskId && !reveal.stop) {
    reveal.messages.add(message);
    return;
  }
  cancelWorkAfterSend();
  if (taskId) reveal = { taskId, messages: new Set([message]) };
}

export function cancelWorkAfterSend(message?: string) {
  if (!reveal) return;
  if (message !== undefined && (!reveal.messages.delete(message) || reveal.messages.size)) return;
  const { stop } = reveal;
  reveal = undefined;
  stop?.();
}

/** A read of the newest History window and a Run change may land in either order. */
export function showWorkAfterSend(taskId: string, events: readonly HistoryEvent[] | undefined,
  runs: readonly ControlRunDTO[] | undefined, feed: HTMLElement | null) {
  const waiting = reveal;
  if (waiting?.taskId !== taskId || waiting.stop || !runs?.length || !events || !feed) return;
  for (const event of events) {
    if (event.taskId !== taskId || !event.message || !waiting.messages.has(event.message)
      || event.kind !== "request" && event.kind !== "answer") continue;
    const requestedAt = Date.parse(event.at);
    const run = runs.find(run => (event.kind === "request" ? run.requestId === event.id : run.id === event.recipient?.runId)
      && isWorking(run) && Date.parse(run.startedAt) >= requestedAt);
    if (!run) continue;
    const row = feed.querySelector<HTMLElement>(`[data-working-run="${CSS.escape(run.id)}"]`);
    if (!row) continue;
    const divider = feed.closest("[data-reader-content]")?.querySelector<HTMLElement>(":scope > [data-head-title] > [data-reader-divider]");
    if (!divider) return;
    const line = row.querySelector<HTMLElement>("[data-work-line]") ?? row;
    waiting.messages = new Set([event.message]);
    waiting.stop = scrollReport(divider, { revealFrom: row, revealThrough: line }, () => { if (reveal === waiting) reveal = undefined; });
    return;
  }
}
