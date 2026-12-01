import type { Boundary } from '../receiver/history-turn-boundaries.js';
import type { HistoryEvent } from '../receiver/task-reads.js';
import { requestHeading } from '@alpacawork/contract';
import type { AnalysisTurnRow } from '@alpacawork/contract/analysis';

export const turnAsk = (boundary: Boundary) => boundary.asks[0];
export function turnAsker(event: HistoryEvent | undefined): AnalysisTurnRow['by'] {
  const kind = event?.author?.kind;
  return kind === 'human' ? 'user' : kind === 'main' ? 'coordinator' : kind === 'parent' ? 'parent' : null;
}

export function askText(event: HistoryEvent) {
  if (event.kind === 'dialogue') return { source: 'user' as const, text: event.title };
  if (event.kind === 'answer' && event.answerText !== undefined) return { source: 'user' as const, text: event.answerText };
  return requestText(event.author?.kind, event.summary || event.title);
}

export const requestText = (author: string | undefined, text: string) =>
  ({ source: author === 'human' ? 'user' as const : 'request' as const, text });

export const askWords = (event: HistoryEvent) => requestHeading(askText(event).text);
