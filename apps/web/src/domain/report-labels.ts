import { taskStatement } from "@alpacawork/contract/coordinator";
import type { ReportEvent } from "./report-events";

export const recordHeading = (report: Pick<ReportEvent, "note" | "text" | "taskId">) => taskStatement(
  (report.note?.title ?? report.text).replace(/\bR\d+\b/g, "").replace(/\s+/g, " ").trim(), report.taskId,
);

export const firstReportLine = (text: string) => {
  for (const [line] of text.matchAll(/[^\n]+/g)) {
    const label = line.replace(/^[-*>#\s]+|\*\*|`/g, '').trim();
    if (label) return label;
  }
  return '';
};

/**
 * Your words as an instruction quotes them before what the Coordinator asks: a label and the words in 「」, the label free to
 * hold its own 「」 and, in parentheses, a time with its colon.
 */
const QUOTED = /^(?:[^\n「」:：（(]|[（(][^\n）)]*[）)]|「[^\n」]*」){1,200}[:：][ \t]*「/;
/** A line after your words that points at what you attached, such as 「利用者の画面: /path/shot.png（…）」. */
const ATTACHED = /^[^\n:：]{1,40}[:：][ \t]*`?(?:\/|~\/|https?:\/\/)[^\n]*(?:\n|$)/;
/**
 * What follows your words when `said` opens with them, as a Markdown quote or a label and the words in 「」; null when it
 * does not. Words in 「」 are a quote only when they end their line, or a sentence that more follows: 「目的: 「今日」の開閉を
 * 直す」 names a thing in its own sentence.
 */
function afterQuote(said: string): string | null {
  if (said.startsWith('>')) {
    const lines = said.split('\n');
    let at = 0;
    while (at < lines.length && lines[at]!.startsWith('>')) at++;
    return lines.slice(at).join('\n');
  }
  const open = QUOTED.exec(said);
  if (!open) return null;
  for (let at = open[0].length - 1, depth = 0; at < said.length; at++) {
    if (said[at] === '「') depth++;
    else if (said[at] === '」' && --depth === 0) {
      const rest = said.slice(at + 1);
      return /^[ \t]*(?:\n|$)/.test(rest) ? rest : /^[。.]\s*\S/.test(rest) ? rest.slice(1) : null;
    }
  }
  return null;
}
/**
 * What the Coordinator asked in its own words: an instruction opens with your words, each quoted as a Markdown quote or, as
 * earlier instructions do, a label and the words in 「」, perhaps with lines pointing at what you attached, and its own
 * request follows. All of it when that is all there is.
 */
export function ownWords(text: string): string {
  let rest: string | null = null;
  for (let next = afterQuote(text.trimStart()); next !== null; next = afterQuote(rest.trimStart())) {
    rest = next;
    for (let line; (line = ATTACHED.exec(rest.trimStart())); ) rest = rest.trimStart().slice(line[0].length);
  }
  return rest?.trim() || text;
}

/**
 * An instruction's words as its closed row says them, on one run of text: what the Coordinator asked in its own words
 * (ownWords). An instruction that is your words alone, all of it a Markdown quote, says those words: the quote's marks
 * (`>` at each line's start) are how it was written, not what it says. A `>` right before anything
 * else (">= 3") is the text's own and stays.
 */
export function previewWords(text: string): string {
  return ownWords(text).replace(/^[ \t]*(?:>(?!=)[ \t]?)+/gm, '').replace(/\s+/g, ' ').trim();
}
