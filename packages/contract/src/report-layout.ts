import type { HistoryEventKind } from './history-events.js';

/** Kinds a row is named by, so it says something without words of its own. */
const LABELLED: ReadonlySet<HistoryEventKind> = new Set(["request", "answer", "error", "run_end", "dialogue"]);
/**
 * Kinds that only close a wait. The wait's own card says how it closed (its released mark), so a row of their own
 * would tell it twice, beside whatever newer record closed it.
 */
const CLOSES_A_WAIT: ReadonlySet<HistoryEventKind> = new Set(["withdrawn", "expired"]);
/** How History displays a record: a card, a row, or nothing when it has nothing to say. */
export const displayKind = (report: {
  kind: HistoryEventKind; mark: object | null; changed?: string; finish?: boolean; text: string; description: string | null;
}): "report" | "line" | "record" =>
  report.mark ? "report" : CLOSES_A_WAIT.has(report.kind) ? "record"
    : LABELLED.has(report.kind) || report.changed || report.finish || report.text || report.description ? "line" : "record";
