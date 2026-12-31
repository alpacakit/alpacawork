import { OTHER_WORD, STOP_WORD, choiceWord, readAnswerParts, type AnswerPart } from "@alpacawork/contract";
import { taskStatement } from "@alpacawork/contract/coordinator";
/**
 * A question's `decide` items (what it asks, fixed when it was asked: the task view's `questions[].decide`) as the
 * screen draws them: each question with its number, its choices to press and its note. Pressing a choice answers
 * `<n>-<its word>`. Two choices are the app's own, named by the screen in the reader's language and answered by a
 * word the app keeps: Stop (offered when the question says what stopping means), which stops the task instead of
 * answering, and Other, which every question offers.
 */
export type Choice = { name: string; answer: string; text: string; recommended: string | null };
export type Question = { n: string; ask: string; choices: Choice[]; stop: string | null; note: string };

/** How an answer is written: the question's number, then the word that answers it. */
const answerKey = (n: string, word: string) => `${n}-${word}`;
const text = (value: unknown) => typeof value === "string" ? value : "";

/** The one reading of a question's choices: its items as its asking record fixed them, never the task's values now. */
export function decideOf(items: readonly Record<string, unknown>[]): Question[] {
  return items.map((item, at) => {
    const n = String(at + 1), choices = Array.isArray(item.decide_choices) ? item.decide_choices as Record<string, unknown>[] : [];
    return { n, ask: text(item.decide_question), stop: text(item.decide_stop) || null, note: text(item.decide_note),
      choices: choices.map(choice => ({ name: text(choice.decide_choice), answer: answerKey(n, choiceWord(text(choice.decide_choice))),
        text: text(choice.decide_choice_detail), recommended: text(choice.decide_choice_recommended) || null })) };
  });
}

/**
 * A written answer `<n>-<word>` as the screen says it: the question's number, and its word, the app's own two (Stop,
 * Other) by the names the screen gives them in the reader's language. Null when the words are not an answer.
 */
export function readAnswer(answer: string, names: { stop: string; other: string }): { n: string; word: string } | null {
  const found = /^([1-9]\d*)-(\S+)$/.exec(answer);
  if (!found) return null;
  const word = found[2]!;
  return { n: found[1]!, word: word === OTHER_WORD ? names.other : word === STOP_WORD ? names.stop : word };
}

/** An answer is Stop or Other by its word, wherever it is read. */
export const isOtherAnswer = (answer: { n: string; answer: string }) => answer.answer === answerKey(answer.n, OTHER_WORD);
export const isStop = (question: Question, choice: Choice) => choice.answer === answerKey(question.n, STOP_WORD);
export const isOther = (question: Question, choice: Choice) => isOtherAnswer({ n: question.n, answer: choice.answer });
/**
 * What a question offers to press, in order: its choices, Stop with what stopping means here (when it says so), then
 * Other, chosen as one of them is (one per question, pressed again to take back) with the person's own words to
 * follow; for a question with no choices it is how it is answered. `names` are the two as the screen reads them.
 */
export function offeredChoices(question: Question, names: { stop: string; other: string }): Choice[] {
  return [...question.choices,
    ...question.stop === null ? [] : [{ name: names.stop, answer: answerKey(question.n, STOP_WORD), text: question.stop, recommended: null }],
    { name: names.other, answer: answerKey(question.n, OTHER_WORD), text: "", recommended: null }];
}

/**
 * What a closed question's answer says, as its row reads it: the choice picked for each question number it still
 * offers, and the words written after the Task it was addressed to and its choices' labels. `quote` is the user's own
 * words when the Coordinator relayed the answer; otherwise `answerText` is the answer's fixed text. `picks` are the
 * choices the answer named when it came (HistoryEvent `picks`).
 */
export type ReadAnswerTo = {
  /** The same answer keys the waiting choices use, including Other and Stop. */
  picks: ReadonlyMap<string, string>;
  /** The words the answer wrote after its Task and labels; null when it wrote none (`1-B` alone says nothing more). */
  words: string | null;
};
/**
 * An answer's leading labels and the words after them, read as the server reads an answer (`readAnswerParts`) and as
 * `answerLine` and the work's answer row draw it: a leading Task is taken off, then each `<n>-<word>` at the start is
 * a label (the app's `other` and `stop` included). When `picks` names the choice, its own word cuts the label, so
 * `1-B、ただし…` leaves the words after the punctuation; without a pick the label is cut at the first Japanese
 * punctuation the server uses for a run-on word. `chosen` keeps the labels' words in order, `other` says one was Other,
 * and `rest` is what the person wrote after them. With `keepUnbacked`, a label `picks` does not back (and that is not
 * Other or Stop) stays in `rest` with the words after it, because an unrecognised label is the person's own text.
 */
export type AnswerLabels = { chosen: string[]; other: boolean; rest: string };
const TASK_LABEL = /^\s*(?:T\d+(?:（[^\n]*?）)?\s+)?/;
const ANSWER_LABEL = /^([1-9]\d{0,2})-(\S+)[ \t]*/;
const PUNCTUATION = /^[。．.、,，!！?？)）]+/;
const RUN_ON = /[。、，．]/;
const indent = (text: string) => text.replace(/^[ \t]*/, "");
export function readAnswerLabels(words: string, picks?: readonly { n: number; choice: string }[], keepUnbacked = false): AnswerLabels {
  const picked = new Map((picks ?? []).map(pick => [String(pick.n), choiceWord(pick.choice)]));
  const chosen: string[] = [];
  let rest = indent(words.replace(TASK_LABEL, "").trimStart()), other = false;
  for (let found; (found = ANSWER_LABEL.exec(rest));) {
    const label = found[1]!, token = found[2]!, prefix = label.length + 1, pickedWord = picked.get(label);
    const tail = pickedWord !== undefined && token.startsWith(pickedWord) ? token.slice(pickedWord.length) : null;
    if (pickedWord !== undefined && tail !== null && (tail === "" || PUNCTUATION.test(tail))) {
      rest = indent(rest.slice(prefix + pickedWord.length).replace(PUNCTUATION, ""));
      chosen.push(pickedWord);
      continue;
    }
    const cut = token.search(RUN_ON), word = cut === -1 ? token : token.slice(0, cut);
    if (keepUnbacked && word !== OTHER_WORD && word !== STOP_WORD) break;
    rest = rest.slice(prefix + word.length);
    if (cut !== -1) rest = rest.slice(1);
    rest = indent(rest);
    if (word === OTHER_WORD) other = true; else chosen.push(word);
  }
  return { chosen, other, rest };
}
/**
 * The words an answer wrote after the Task it was addressed to and its choices' labels. The Task is taken off with
 * `taskStatement`, so a message that opens with `T12（title） 1-B` leaves what stands after the label. With
 * `keepUnbacked`, a label no pick backs stays with the words (see `readAnswerLabels`).
 */
export function answerWords(text: string, taskId: string, picks?: readonly { n: number; choice: string }[], keepUnbacked = false): string | null {
  return readAnswerLabels(taskStatement(text, taskId), picks, keepUnbacked).rest.trim() || null;
}
/** The choices a question offers as `readAnswerParts` reads them: the server's own reading of an answer's labels. */
const askedChoices = (questions: readonly Question[]) => questions.map(question => ({
  decide_choices: question.choices.map(choice => ({ decide_choice: choice.name, decide_choice_recommended: choice.recommended ?? "" })),
}));
export function readAnswerTo(questions: readonly Question[], answer: { picks?: readonly { n: number; choice: string }[]; answerText?: string; quote?: string }, taskId: string): ReadAnswerTo {
  const byNumber = new Map(questions.map(question => [question.n, question]));
  const picks = new Map<string, string>();
  const resolved: { n: number; choice: string }[] = [];
  const record = (n: string, choice: Choice) => {
    picks.set(n, choice.answer);
    resolved.push({ n: Number(n), choice: choice.name });
  };
  for (const pick of answer.picks ?? []) {
    const n = String(pick.n), choice = byNumber.get(n)?.choices.find(each => each.name.trim() === pick.choice);
    if (choice) record(n, choice);
  }
  // The Coordinator may carry the user's words with a supplement of its own; the quote is what the person said.
  const text = (answer.quote?.trim() || answer.answerText?.trim()) ?? null;
  // History records named choices in picks. Other and Stop live in the labels, even alongside recorded picks.
  // Only infer named choices from the labels when the answer carried no usable picks.
  const inferChoices = !picks.size;
  const labels = text ? readAnswerParts(askedChoices(questions), text) : null;
  for (const item of labels?.items ?? []) {
    const n = String(item.n), question = byNumber.get(n);
    if (!question || picks.has(n)) continue;
    if (item.kind === "other") picks.set(n, answerKey(n, OTHER_WORD));
    if (item.kind === "stop" && question.stop !== null) picks.set(n, answerKey(n, STOP_WORD));
    if (inferChoices && item.kind === "choice") {
      const choice = question.choices[item.choice - 1];
      if (choice) record(n, choice);
    }
  }
  return { picks, words: text ? answerWords(text, taskId, resolved, true) : null };
}
/** The answer keys of what a recorded answer chose, by question number; an item it chose nothing for has none. */
export function picksIn(questions: readonly Question[], parts: readonly AnswerPart[]): ReadonlyMap<string, string> {
  return new Map(parts.flatMap(part => {
    const n = String(part.n);
    const answer = part.kind === "choice" ? questions.find(each => each.n === n)?.choices[part.choice - 1]?.answer
      : part.kind === "other" ? answerKey(n, OTHER_WORD) : part.kind === "stop" ? answerKey(n, STOP_WORD) : undefined;
    return answer ? [[n, answer] as const] : [];
  }));
}
/** An answer's words after the labels of the choices its picks name; without picks it is the answer whole. */
export function answerWithoutPicks(words: string, picks?: readonly { n: number; choice: string }[]): string {
  return picks?.length ? readAnswerLabels(words, picks, true).rest : words;
}
