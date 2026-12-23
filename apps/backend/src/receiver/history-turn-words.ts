import { RESULT_HEAD_LENGTH } from '@alpacawork/contract';

const listItem = /^(?:[-*+・]\s*|\d+[.．)]\s*|[①-⑳]\s*)/u;
const LINE_MAX = 2000;
export const historyRequestLength = 2000;
const lineText = (line: string) => line.slice(0, LINE_MAX).trim().replace(/^(?:#{1,6}|>)\s*/, '').replace(/\*\*|\x60/g, '').replace(/\[([^[\]\n]*)\]\([^()\n]*\)/g, '$1').replace(/^(?:題|title)\s*[:：]\s*/iu, '').trim();
const label = /^(?:題|タイトル|概要|結論|要約|説明|依頼|目的|title|summary|result|request|goal|objective)[:：]?$/iu;
const sentences = (line: string) => line.split(/(?<=[。！？])|(?<=[.!?])(?=\s)/u).map(text => text.trim()).filter(Boolean);
/** How the work was looked into, not what came of it. */
const checked = /(?:点検しました|確認しました|確かめました|試験しました|検証しました|テストしました|触りました|読みました|見ました|試しました|撮り直しました|していません|消しました|置きました|読んだのは.*です)[。]?$|^(?:I |We )?(?:checked|verified|tested|reviewed)\b/iu;

/** One line of a reply, passing over checks and section labels. */
export function reportWords(text: string, truncated = false) {
  const lines = text.split(/\r?\n/).map(lineText).filter(line => line && !label.test(line) && !line.startsWith('|'));
  const top = lines[0] ?? '', said = sentences(top.replace(listItem, '')).filter(line => !checked.test(line));
  // Nothing on the first line but how it was looked into: the first section's name with the first thing under it.
  const section = said.length ? -1 : lines.findIndex((line, at) => at > 0 && line.length < 40 && !/[。.]$/u.test(line));
  const under = section > 0 ? lines[section + 1] : undefined, plain = (line: string) => line.replace(listItem, '');
  const words = said.length ? said.join('') === top.replace(listItem, '').replace(/(?<=[。！？])\s+/gu, '') ? top.replace(listItem, '') : said.join(/[。！？]/u.test(top) ? '' : ' ')
    : under ? `${plain(lines[section]!)}: ${plain(under)}` : lines.slice(1).map(plain).find(line => !checked.test(line)) ?? top;
  return { words, more: truncated || text.trim() !== words };
}

/** The same summary is used by the turn and by the live card when the Run ends. */
export function runReportWords(head: string | null) {
  return reportWords(head ?? '', head?.length === RESULT_HEAD_LENGTH);
}

export function excerpt(text: string, max: number, more = false) {
  if (text.length <= max) return { words: text, more };
  const end = max - Number(/[\uD800-\uDBFF]/u.test(text[max - 1]!));
  return { words: text.slice(0, end), more: true };
}
