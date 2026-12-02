import { expect, test } from 'vitest';
import { firstReportLine, ownWords } from '../src/domain/report-labels';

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
