import { createHash } from 'node:crypto';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';

export function pageOf<T>(rows: readonly T[], selection: readonly unknown[], cursor: string | undefined, limit: number,
  fits: (row: T) => boolean = () => true) {
  const selector = createHash('sha256').update(JSON.stringify(selection)).digest('base64url').slice(0, 22);
  let offset = 0;
  if (cursor) {
    const match = /^([\w-]{22})\.(\d+)$/.exec(cursor);
    if (!match || match[1] !== selector || !Number.isSafeInteger(Number(match[2])))
      throw new Problem(PROBLEM_CODE.invalidInput, 'Use a cursor from the same analysis list');
    offset = Number(match[2]);
  }
  const page: T[] = [];
  for (let end = Math.min(rows.length, offset + limit); offset < end; offset++) {
    const row = rows[offset]!;
    if (!fits(row) && page.length) break;
    page.push(row);
  }
  return { rows: page, total: rows.length, cursor: offset < rows.length ? `${selector}.${offset}` : null };
}
