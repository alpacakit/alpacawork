const listItem = /^(?:[-*+・]\s*|\d+[.．)]\s*|[①-⑳]\s*)/u;
const lineText = (line: string) => line.trim().replace(/^(?:#{1,6}|>)\s*/, '').replace(/\*\*|\x60/g, '').trim();
const label = /^(?:題|タイトル|概要|結論|要約|説明|依頼|目的|title|summary|result|request|goal|objective)[:：]?$/iu;
const greeting = /^(?:ありがとう|取り込みました|Written by\b|Sent by\b|Thanks\b|Thank you\b)/iu;
const sentences = (line: string) => line.split(/(?<=[。！？])|(?<=[.!?])(?=\s)/u).map(text => text.trim()).filter(Boolean);
const sentence = (line: string) => sentences(line)[0] ?? '';
const vague = (line: string) => /^(?:次の|下の|以下|そのとおり|直しだけ|続けて|(?:please\s+)?(?:do|fix|check|review|address)\s+(?:the|these|those)\s+(?:following|items|points|below)\b)/iu.test(line);
const checked = /(?:点検|確認|試験|検証|テスト)(?:しました|しました。)$|^(?:I |We )?(?:checked|verified|tested)\b/iu;

/** Take a sentence of the original text. A list can supply the first concrete instruction. */
export const concreteAim = (words: string) => words && !vague(words) ? words : null;

export function requestWords(text: string) {
  const lines = text.split(/\r?\n/).map(lineText).filter(line => line && !label.test(line) && !greeting.test(line) && !line.startsWith('|'));
  const prose = lines.filter(line => !listItem.test(line)).flatMap(sentences);
  const items = lines.filter(line => listItem.test(line)).map(line => sentence(line.replace(listItem, '')));
  const asks = prose.find(line => /(ください|お願いします)[。！]?$/u.test(line) && !vague(line));
  const words = asks ?? prose.find(line => !vague(line)) ?? items[0] ?? prose[0] ?? '';
  return { words, more: text.trim() !== words };
}

export function reportWords(text: string, truncated = false) {
  const lines = text.split(/\r?\n/).map(lineText).filter(line => line && !label.test(line) && !line.startsWith('|'));
  const sentences = lines.map(line => sentence(line.replace(listItem, '')));
  const words = sentences.find(line => !checked.test(line)) ?? sentences[0] ?? '';
  return { words, more: truncated || text.trim() !== words };
}
