export const firstReportLine = (text: string) => {
  for (const [line] of text.matchAll(/[^\n]+/g)) {
    const label = line.replace(/^[-*>#\s]+|\*\*|`/g, '').trim();
    if (label) return label;
  }
  return '';
};

/** Your words as an instruction quotes them before what the Coordinator asks: a label and the words in 「」, the label free to hold its own 「」. */
const QUOTED = /^(?:[^\n「」:：]|「[^\n」]*」){1,200}[:：][ \t]*「/;
/** A line after your words that points at what you attached, such as 「利用者の画面: /path/shot.png（…）」. */
const ATTACHED = /^[ \t]*[^\n:：]{1,40}[:：][ \t]*(?:\/|~\/|https?:\/\/)[^\n]*(?:\n|$)/;
/**
 * What the Coordinator asked in its own words: an instruction opens with your words, as a Markdown quote or, as earlier
 * instructions do, a label and the words in 「」, perhaps followed by lines pointing at what you attached, and its own
 * request follows. All of it when that is all there is.
 */
export function ownWords(text: string): string {
  const said = text.trimStart(), lines = said.split('\n');
  let rest: string | null = null;
  if (lines[0]!.startsWith('>')) {
    let at = 0;
    while (at < lines.length && lines[at]!.startsWith('>')) at++;
    rest = lines.slice(at).join('\n');
  } else {
    const open = QUOTED.exec(said);
    for (let at = open ? open[0].length - 1 : said.length, depth = 0; at < said.length; at++) {
      if (said[at] === '「') depth++;
      else if (said[at] === '」' && --depth === 0) { rest = said.slice(at + 1).replace(/^[。.]/, ''); break; }
    }
  }
  for (let line; rest && (line = ATTACHED.exec(rest.trimStart())); ) rest = rest.trimStart().slice(line[0].length);
  return rest?.trim() || text;
}
