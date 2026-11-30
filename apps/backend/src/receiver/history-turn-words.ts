/**
 * One line of a request or a reply, taken from it word for word: what is asked, and what came back. A heading that only
 * names a section, a greeting and how the work was looked into are passed over; nothing is written anew.
 */
const listItem = /^(?:[-*+・]\s*|\d+[.．)]\s*|[①-⑳]\s*)/u;
const LINE_MAX = 2000;
const lineText = (line: string) => line.slice(0, LINE_MAX).trim().replace(/^(?:#{1,6}|>)\s*/, '').replace(/\*\*|\x60/g, '').replace(/\[([^[\]\n]*)\]\([^()\n]*\)/g, '$1').replace(/^(?:題|title)\s*[:：]\s*/iu, '').trim();
const label = /^(?:題|タイトル|概要|結論|要約|説明|依頼|目的|title|summary|result|request|goal|objective)[:：]?$/iu;
const greeting = /^(?:ありがとう|取り込みました|Written by\b|Sent by\b|Thanks\b|Thank you\b)/iu;
/** A side remark in brackets is not what a sentence asks. */
const bare = (line: string) => line.replace(/（[^（）]*）/g, '').trim();
const sentences = (line: string) => line.split(/(?<=[。！？])|(?<=[.!?])(?=\s)/u).map(text => text.trim()).filter(Boolean);
const sentence = (line: string) => sentences(line)[0] ?? '';
const asks = /(?:ください|お願いします|お願いする)[。！]?$/u;
const holdsBack = /(?:しないで|せず|触らないで|続けて)[^。]*ください[。！]?$|^(?:続けて|もう1点)|点お願いします[。！]?$/u;
const vague = (line: string) => line.length < 8 || greeting.test(line) || /^(?:次の|下の|以下|そのとおり|直した版|直しだけ|続けて|再点検の依頼|(?:please\s+)?(?:do|fix|check|review|address)\s+(?:the|these|those)\s+(?:following|items|points|below)\b)/iu.test(line);
const role = /^あなたは.*(?:役|担当)です[。]?$/u;
/** How the work was looked into, not what came of it. */
const checked = /(?:点検しました|確認しました|確かめました|試験しました|検証しました|テストしました|触りました|読みました|見ました|試しました|撮り直しました|していません|消しました|置きました|読んだのは.*です)[。]?$|^(?:I |We )?(?:checked|verified|tested|reviewed)\b/iu;

/** A sentence that says what is asked without the words around it. */
export const concreteAim = (words: string) => words && !vague(words) ? words : null;

export function requestWords(text: string) {
  const lines = text.split(/\r?\n/).map(lineText).filter(line => line && !label.test(line) && !line.startsWith('|'));
  const prose = lines.filter(line => !listItem.test(line)).flatMap(line => sentences(bare(line))).filter(line => !greeting.test(line));
  const items = lines.filter(line => listItem.test(line)).map(line => sentence(line.replace(listItem, ''))).filter(Boolean);
  const asked = prose.filter(line => asks.test(line) && !holdsBack.test(line));
  const points = asked[0];
  // A sentence that only points to a list is followed by the first thing on it.
  const words = asked.find(line => !vague(line)) ?? (points && items[0] ? `${points.replace(/[。：:]$/u, '')}：${items[0]}` : undefined)
    ?? prose.find(line => !vague(line) && !role.test(line) && !holdsBack.test(line)) ?? items[0] ?? prose[0] ?? lines[0] ?? '';
  return { words: words.replace(/。$/u, ''), more: text.trim() !== words };
}

export function reportWords(text: string, truncated = false) {
  const lines = text.split(/\r?\n/).map(lineText).filter(line => line && !label.test(line) && !line.startsWith('|'));
  const top = lines[0] ?? '', said = sentences(top.replace(listItem, '')).filter(line => !checked.test(line));
  // Nothing on the first line but how it was looked into: the first section's name with the first thing under it.
  const section = said.length ? -1 : lines.findIndex((line, at) => at > 0 && line.length < 40 && !/[。.]$/u.test(line));
  const under = section > 0 ? lines[section + 1] : undefined, plain = (line: string) => line.replace(listItem, '');
  const words = said.length ? said.join('') === top.replace(listItem, '').replace(/(?<=[。！？])\s+/gu, '') ? top.replace(listItem, '') : said.join(/[。！？]/u.test(top) ? '' : ' ')
    : under ? `${plain(lines[section]!)}：${plain(under)}` : lines.slice(1).map(plain).find(line => !checked.test(line)) ?? top;
  return { words, more: truncated || text.trim() !== words };
}
