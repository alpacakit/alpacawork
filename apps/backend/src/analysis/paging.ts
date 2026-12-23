import { createHash } from 'node:crypto';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';

export const PAGE_ROWS_BYTES = 33_000;
export const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
export const pageBytes = <T>(render: (row: T) => unknown, remaining = PAGE_ROWS_BYTES) =>
  (row: T) => (remaining -= jsonBytes(render(row)) + 1) >= 0;

export function pageOf<T>(rows: readonly T[], selection: readonly unknown[], cursor: string | undefined, limit: number,
  { fits = () => true, invalidCursor = 'Use a cursor from the same analysis list', requireFit = false }:
    { fits?: (row: T) => boolean; invalidCursor?: string; requireFit?: boolean } = {}) {
  const selector = createHash('sha256').update(JSON.stringify(selection)).digest('base64url').slice(0, 22);
  let offset = 0;
  if (cursor) {
    const match = /^([\w-]{22})\.(\d+)$/.exec(cursor);
    if (!match || match[1] !== selector || !Number.isSafeInteger(Number(match[2])))
      throw new Problem(PROBLEM_CODE.invalidInput, invalidCursor, undefined, { reason: { kind: 'invalid_page_cursor' } });
    offset = Number(match[2]);
  }
  const page: T[] = [];
  for (let end = Math.min(rows.length, offset + limit); offset < end; offset++) {
    const row = rows[offset]!;
    if (!fits(row)) {
      if (page.length) break;
      if (requireFit) throw new Problem(PROBLEM_CODE.unavailable, 'One turn record exceeds the page size', undefined,
        { reason: { kind: 'turn_record_too_large' } });
    }
    page.push(row);
  }
  return { rows: page, total: rows.length, cursor: offset < rows.length ? `${selector}.${offset}` : null };
}
