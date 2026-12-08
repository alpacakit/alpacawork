import { expect, test } from 'vitest';
import { answerLine } from '../src/domain/history-rows';
import { decideOf, readAnswerLabels, readAnswerTo } from '../src/domain/questions';

test('an answer names its choices and leaves only the words written after its Task and labels', () => {
  const questions = decideOf([{ decide_question: 'How should the checklist open?', decide_choices: [
    { decide_choice: 'A 一覧に状態を出す' }, { decide_choice: 'B 状態を見せ、説明は押して開く' }] }]);
  const destination = 'T1265（History でチェックリストをすぐ開けるようにする）';
  const pickB = [{ n: 1, choice: 'B 状態を見せ、説明は押して開く' }];
  // A choice alone says nothing more than the mark: the Task and the `1-B` label are not repeated as words.
  const picked = readAnswerTo(questions, { picks: pickB, answerText: `${destination} 1-B` }, 'T1265');
  expect([...picked.picks]).toEqual([['1', 'B 状態を見せ、説明は押して開く']]);
  expect(picked.words).toBeNull();
  // Words after a chosen choice are the answer's own, without the Task or its label.
  const added = readAnswerTo(questions, { picks: [{ n: 1, choice: 'A 一覧に状態を出す' }],
    answerText: `${destination} 1-A まずはこれで` }, 'T1265');
  expect(added.words).toBe('まずはこれで');
  // The Coordinator relays the user's words with a supplement of its own: the quote is what the person said.
  const relayed = readAnswerTo(questions, { picks: pickB,
    answerText: '> 1-B 読み込んだスキルはアイコンでいいと思うよ。\n\n（コーディネーターの補足）…を採用し、読み込んだスキルは文字では…という意味と読んでいます。',
    quote: '1-B 読み込んだスキルはアイコンでいいと思うよ。' }, 'T1265');
  expect([...relayed.picks]).toEqual([['1', 'B 状態を見せ、説明は押して開く']]);
  expect(relayed.words).toBe('読み込んだスキルはアイコンでいいと思うよ。');
  // Japanese punctuation with no space after the label is not part of the label: the words after it remain.
  expect(readAnswerLabels(`${destination} 1-B、ただし色は青で`, pickB).rest).toBe('ただし色は青で');
  expect(readAnswerTo(questions, { picks: pickB, answerText: `${destination} 1-B。理由は後で書きます` }, 'T1265').words)
    .toBe('理由は後で書きます');
  // The answer line and the work's answer row keep the same words after a choice and its punctuation.
  expect(answerLine('1-B、ただし色は青で')).toBe('B ただし色は青で');
  expect(answerLine('1-B。理由は後で書きます')).toBe('B 理由は後で書きます');
  // Other marks no choice and keeps only the words written after it.
  const other = readAnswerTo(questions, { answerText: `${destination} 1-other そもそも手順の記録が読めないや…UXの観点で考えて` }, 'T1265');
  expect([other.picks.size, other.words]).toEqual([0, 'そもそも手順の記録が読めないや…UXの観点で考えて']);
  // An older answer without picks cannot mark a choice, but its words still read without the Task and label.
  const old = readAnswerTo(questions, { answerText: `${destination} 1-A 前の案のままで` }, 'T1265');
  expect([old.picks.size, old.words]).toEqual([0, '前の案のままで']);
});
