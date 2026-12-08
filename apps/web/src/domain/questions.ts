import { OTHER_WORD, STOP_WORD, choiceWord } from "@alpacawork/contract";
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
 * offers, the words written beyond the answer's `<n>-<word>` labels, and the whole fixed answer text when it named no
 * choice the question offers (an older answer, whose choices cannot be marked). `answerText` is the answer's fixed text;
 * `picks` are the choices the answer named when it came (HistoryEvent `picks`).
 */
export type ReadAnswerTo = {
  /** The choice's name in the question, by the question's number, for each pick the question still offers. */
  picks: ReadonlyMap<string, string>;
  /** The words the answer wrote under its labels; null when it wrote none or its fixed text is shown whole (`raw`). */
  words: string | null;
  /** Its fixed text, shown as it is when no choice it names can be marked here. */
  raw: string | null;
};
const ANSWER_LABEL = /^([1-9]\d*)-(\S+)[ \t]*/;
export function readAnswerTo(questions: readonly Question[], answer: { picks?: readonly { n: number; choice: string }[]; answerText?: string }): ReadAnswerTo {
  const byNumber = new Map(questions.map(question => [question.n, question.choices]));
  const picks = new Map<string, string>();
  for (const pick of answer.picks ?? []) {
    const n = String(pick.n), choice = byNumber.get(n)?.find(each => each.name.trim() === pick.choice);
    if (choice) picks.set(n, choice.name);
  }
  const text = answer.answerText?.trim();
  if (!text) return { picks, words: null, raw: null };
  // A choice's name is marked above; `other` names none, so its words stand as the answer's own. A label is an item's
  // `<n>-<word>` at the start of a line, the words after it the person's.
  const words: string[] = [];
  let other = false;
  for (const line of text.split("\n")) {
    let rest = line.trim();
    for (let found; (found = ANSWER_LABEL.exec(rest));) {
      if (found[2] === OTHER_WORD || found[2] === STOP_WORD) other = true;
      rest = rest.slice(found[0].length);
    }
    if (rest) words.push(rest);
  }
  if (!picks.size && !other) return { picks, words: null, raw: text };
  return { picks, words: words.join("\n").trim() || null, raw: null };
}
