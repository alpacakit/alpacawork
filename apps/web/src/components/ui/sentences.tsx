import { Fragment } from "react";
import { useTranslation } from "react-i18next";

/**
 * A particle right after a closing quote or a Latin word (「…」を, AI も) ends its phrase, which the browser does not see:
 * kept on its line. Longer kana is a word of its own (alpacawork へようこそ), which a narrow line may need to break before.
 */
const heldKana = (text: string) => text.replace(/([」』）A-Za-z0-9]) ?(?=[ぁ-ん]{1,3}(?![ぁ-ん]))/g, held => held.trimEnd() + (held.endsWith(" ") ? "\u00a0" : "\u2060"));

/** A name in quotes, short enough for any line, as `[start, end]` offsets: a line does not break inside it, so it can be found on the screen as it is read here. */
const quotedNames = (text: string) => [...text.matchAll(/["“«][^"“”«»]+["”»]/g)]
  .filter(([name]) => [...name].reduce((width, letter) => width + (/\p{Script=Han}/u.test(letter) ? 2 : 1), 0) <= 30)
  .map(name => [name.index, name.index + name[0].length] as const);
const heldNames = (text: string) => quotedNames(text).reduce((held, [from, to]) =>
  held.slice(0, from) + held.slice(from, to).replaceAll(" ", "\u00a0") + held.slice(to), text);

/** Words by sentence (`gap`: a space follows it); a bold mark's end right after a sentence's end stays with it. A mark inside a name or a number (`AGENTS.md`, `1.5`) ends none. */
export const sentences = (words: string) => [...words.matchAll(/((?:[^。！？.!?]|[.!?]+(?=[A-Za-z0-9]))+(?:[。！？.!?]+(?:<\/b>)?[)）」』”’"»]*|$))(\s*)/g)]
  .map(([, sentence = "", gap = ""]) => ({ sentence, gap: gap.length > 0 }));

/**
 * A few words to be read at a glance, each sentence kept whole on a line where it fits: a line breaks between sentences
 * before it breaks inside one, and inside one at a phrase's end, its lines of even length. In Chinese, where the browser
 * knows no phrases, a line breaks between words, and inside one only when the word alone is wider than the line. Each
 * sentence is its own `span`, and a short name in quotes stays whole (not in Japanese, whose phrases the browser breaks at). What the words mark `<b>…</b>` (inside one sentence) is set in bold: what the reader must
 * not miss. A sentence bold as a whole is marked `data-bold`, so a place can set it apart as the words' lead.
 */
export function Sentences({ words }: { words: string }) {
  const { language } = useTranslation().i18n, chinese = !!language?.startsWith("zh");
  return <>{sentences(language?.startsWith("ja") ? heldKana(words) : heldNames(words)).map(({ sentence, gap }, at) =>
    <Fragment key={at}><span data-bold={/^<b>.*<\/b>$/.test(sentence.trim()) || undefined}
      className={chinese ? "inline-block max-w-full text-balance wrap-break-word [word-break:keep-all]" : "inline-block text-balance [word-break:auto-phrase]"}>
      {marked(sentence, chinese)}</span>{gap && " "}</Fragment>)}</>;
}

const chineseWords = new Intl.Segmenter("zh-CN", { granularity: "word" });
/** A line never starts with a closing mark, nor ends with an opening one; a space breaks it by itself. */
const NEVER_FIRST = /^[\s，。、；：！？）】》」』”’…％%,.;:!?)\]}]/, NEVER_LAST = /[（【《「『“‘([{]$/;
/** Where a Chinese line may break: the offsets between its words. */
function wordBreaks(text: string): number[] {
  const parts = [...chineseWords.segment(text)], names = quotedNames(text);
  return parts.slice(1).filter((part, before) => !NEVER_FIRST.test(part.segment) && !NEVER_LAST.test(parts[before]!.segment)
    && !names.some(([from, to]) => part.index > from && part.index < to))
    .map(part => part.index);
}

/** A sentence's words, those marked `<b>…</b>` in bold (every other piece as it is), with where a Chinese line may break. */
function marked(sentence: string, chinese: boolean) {
  const pieces = sentence.split(/<b>(.*?)<\/b>/g);
  const breaks = chinese ? wordBreaks(pieces.join("")) : [];
  let start = 0;
  return pieces.map((piece, at) => {
    const from = start;
    start += piece.length;
    const cuts = [0, ...breaks.map(offset => offset - from).filter(offset => offset > 0 && offset < piece.length)];
    const words = <>{breaks.includes(from) && <wbr />}
      {cuts.map((cut, index) => <Fragment key={cut}>{index > 0 && <wbr />}{piece.slice(cut, cuts[index + 1])}</Fragment>)}</>;
    return at % 2 === 1 ? <strong key={at} className="font-semibold">{words}</strong> : <Fragment key={at}>{words}</Fragment>;
  });
}
