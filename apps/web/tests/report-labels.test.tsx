import { expect, test } from 'vitest';
import { firstReportLine } from '../src/domain/report-labels';

test.each([
  ['', ''],
  ['\n\n', ''],
  ['\n# > - ** `\r\n\t\n', ''],
  ['\n# > - ** `\r\n\t**結果** `🙂` **完了** \r\n後続の本文', '結果 🙂 完了'],
  ['  見出し\r続き\n本文', '見出し\r続き'],
  ['日本語\u2028English\u2029العربية\n本文', '日本語\u2028English\u2029العربية'],
  ['1-決定 *保持* #後ろ >記号 -そのまま\n本文', '1-決定 *保持* #後ろ >記号 -そのまま'],
])('takes the first nonempty LF-delimited label from %j', (text, expected) => {
  expect(firstReportLine(text)).toBe(expected);
});
