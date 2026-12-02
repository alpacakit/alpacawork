import type { HistoryEvent } from './task-reads.js';

export function askText(event: HistoryEvent) {
  if (event.kind === 'dialogue') return { source: 'user' as const, text: event.title };
  if (event.kind === 'answer' && event.answerText !== undefined) return { source: 'user' as const, text: event.answerText };
  return requestText(event.author?.kind, event.summary || event.title);
}

export const requestText = (author: string | undefined, text: string) =>
  ({ source: author === 'human' ? 'user' as const : 'request' as const, text });

