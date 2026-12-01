import { THEMATIC_BREAK } from './markdown-fences.js';
import { leadingTaskLabel } from './task-tokens.js';

// These are labels in the request's language, independent of the reader's language.
const sectionLabels = new Set([
  '目的', '頼みたいこと', '依頼', '概要', '背景',
  'goal', 'objective', 'request', 'summary', 'task', 'background', 'context',
  '目标', '目標', '请求', '請求', '委托', '委託', '摘要', '简介', '簡介', '任务', '任務',
  'objetivo', 'solicitud', 'resumen', 'tarea', 'antecedentes', 'contexto',
  'solicitação', 'pedido', 'resumo', 'tarefa',
]);
const blockMarks = /^(?:#{1,6}(?:\s+|$)|>\s*|[-*+](?:\s+|$)|[・•]\s*|\p{Nd}{1,3}[.．)）](?:\s+|$)|[①-⑳]\s*)+/u;
const atxStart = /(?:^|[\s>])#{1,6}(?:\s|$)/u;
const atxEnd = /\s+#+\s*$/u;
const inlineMarks = new RegExp([
  /(?<![\\`])(?<ticks>`+)(?<code>[^`]+)\k<ticks>(?!`)/,
  /!?\[(?<label>[^\[\]]*)\]\((?:[^()]|\([^()]*\))*\)/,
  /(?<![\\*])(?<stars>\*{1,3})(?<starred>[^*\s](?:[^*]*?[^*\s])?)\k<stars>(?!\*)/,
  /(?<![\p{L}\p{N}_\\])(?<underscores>_{1,3})(?<underscored>[^_\s](?:[^_]*?[^_\s])?)\k<underscores>(?![\p{L}\p{N}_])/u,
].map(mark => mark.source).join('|'), 'gu');
const fence = /^(?:`{3,}(?!.*`{3})|~{3,})/u;
/** A line is read no further than this: a heading is far shorter, and a pasted line can be as long as a request. */
const READ = 1000;
/** A line up to this is the heading whole; a longer one is a paragraph, and its first sentence is. */
const WHOLE = 100;
const sentenceEnd = /[。！？]|[.!?](?=\s)/gu;
function firstSentence(line: string): string {
  // An end this early is a number's or an abbreviation's.
  for (const end of line.matchAll(sentenceEnd)) if (end.index >= 12) return line.slice(0, end.index + 1);
  return line;
}

function inlineWords(text: string): string {
  return text.replace(inlineMarks, (match, ...parts) => {
    const { code, label, starred, underscored } = parts.at(-1) as Record<string, string | undefined>;
    const inner = label ?? starred ?? underscored;
    return code ?? (inner === undefined ? match : inlineWords(inner));
  });
}

/** The request's first meaningful line; of one that runs on as a paragraph, its first sentence. */
export function requestHeading(text: string): { words: string; more: boolean } {
  for (const [line] of text.matchAll(/[^\r\n]+/gu)) {
    const raw = line.slice(0, READ).trim();
    if (!raw || THEMATIC_BREAK.test(raw) || fence.test(raw)) continue;
    const marks = blockMarks.exec(raw)?.[0] ?? '';
    const content = raw.slice(marks.length);
    let words = inlineWords(atxStart.test(marks) ? content.replace(atxEnd, '') : content).trim();
    if (/^\[alpacawork\](?:\s|$)/iu.test(words)) continue;
    for (let address = leadingTaskLabel(words); address; address = leadingTaskLabel(words))
      words = words.slice(address.to).trimStart();
    const label = words.normalize('NFKC').replace(/[\s:\-–—]+$/u, '').toLowerCase();
    if (!words || sectionLabels.has(label)) continue;
    if (words.length > WHOLE) words = firstSentence(words).trimEnd();
    return { words, more: text.trim() !== words };
  }
  return { words: '', more: !!text.trim() };
}
