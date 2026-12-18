import { expect, test } from 'vitest';
import { firstReportLine, ownWords, previewWords, recordHeading } from '../src/domain/report-labels';

test("a record heading uses its note and removes its task address, run references and extra spacing", () => {
  const record = { taskId: "T1", text: "  First\n  report " };
  expect(recordHeading(record)).toBe("First report");
  expect(recordHeading({ ...record, note: { title: "T1（Billing） R123 Confirm\n the receipt", description: null } })).toBe("Confirm the receipt");
});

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

test.each([
  ['> Make it shorter\n> please\n\nShorten the intro.', 'Shorten the intro.'],
  ['利用者の言葉（2026-12-02）: 「直して」\n\nPR を出してください。', 'PR を出してください。'],
  ['利用者の答え（問い「入れてよいか」へ）: 「1-取り込む」。main へ入れてください。', 'main へ入れてください。'],
  ['利用者の言葉（12-03）: 「見て」\n利用者の画面: /tmp/shot.png（案の絵）\n\n絵を写してください。', '絵を写してください。'],
  ['利用者の言葉（2026-12-02 10:30）: 「直して」\n\nPR を出してください。', 'PR を出してください。'],
  ['利用者の言葉（1）: 「見て」\n\n利用者の言葉（2）: 「直して」\n\n> 三つ目\n\n両方を直してください。', '両方を直してください。'],
  ['利用者の言葉: 「見て」\n利用者の画面: `/tmp/shot.png`\n\n写してください。', '写してください。'],
  ['目的: 「今日」の開閉を直す\n範囲: 画面だけ', '目的: 「今日」の開閉を直す\n範囲: 画面だけ'],
  ['ボタンの文言: 「保存」に変えてください。他は触らない。', 'ボタンの文言: 「保存」に変えてください。他は触らない。'],
  ['範囲: 画面だけ', '範囲: 画面だけ'],
  ['> Only your words', '> Only your words'],
])('an instruction reads as the Coordinator\'s own words after the words it quotes: %j', (text, expected) => {
  expect(ownWords(text)).toBe(expected);
});

test.each([
  // All of it your words, quoted: the words, without the quote's marks, on one run of text.
  ['> First line\n> second line\n>\n> After a break', 'First line second line After a break'],
  ['> Only your words', 'Only your words'],
  ['>> Nested\n>no space', 'Nested no space'],
  // The Coordinator's own words follow the quote: those alone, as before.
  ['> Your words\n\nPlease fix it.\nOn main.', 'Please fix it. On main.'],
  // A mark inside a line is what the words say, not a quote.
  ['Keep a > b as it is', 'Keep a > b as it is'],
  // A comparison at a line's start is the text's own, not a quote's mark.
  ['>= 3 files\n> quoted', '>= 3 files quoted'],
])('a closed instruction says its words without the marks of a quote: %j', (text, expected) => {
  expect(previewWords(text)).toBe(expected);
});
