import { expect, test } from 'vitest';
import { answerLine } from '../src/domain/history-rows';
import { decideOf, readAnswerLabels, readAnswerTo, answerWithoutPicks } from '../src/domain/questions';

test('an answer names its choices and leaves only the words written after its Task and labels', () => {
  const questions = decideOf([{ decide_question: 'How should the checklist open?', decide_choices: [
    { decide_choice: 'A 一覧に状態を出す' }, { decide_choice: 'B 状態を見せ、説明は押して開く' }] }]);
  const destination = 'T1265（History でチェックリストをすぐ開けるようにする）';
  const pickB = [{ n: 1, choice: 'B 状態を見せ、説明は押して開く' }];
  // A choice alone says nothing more than the mark: the Task and the `1-B` label are not repeated as words.
  const picked = readAnswerTo(questions, { picks: pickB, answerText: `${destination} 1-B` }, 'T1265');
  expect([...picked.picks]).toEqual([['1', '1-B']]);
  expect(picked.words).toBeNull();
  // Words after a chosen choice are the answer's own, without the Task or its label.
  const added = readAnswerTo(questions, { picks: [{ n: 1, choice: 'A 一覧に状態を出す' }],
    answerText: `${destination} 1-A まずはこれで` }, 'T1265');
  expect(added.words).toBe('まずはこれで');
  // The Coordinator relays the user's words with a supplement of its own: the quote is what the person said.
  const relayed = readAnswerTo(questions, { picks: pickB,
    answerText: '> 1-B 読み込んだスキルはアイコンでいいと思うよ。\n\n（コーディネーターの補足）…を採用し、読み込んだスキルは文字では…という意味と読んでいます。',
    quote: '1-B 読み込んだスキルはアイコンでいいと思うよ。' }, 'T1265');
  expect([...relayed.picks]).toEqual([['1', '1-B']]);
  expect(relayed.words).toBe('読み込んだスキルはアイコンでいいと思うよ。');
  // Japanese punctuation with no space after the label is not part of the label: the words after it remain.
  expect(readAnswerLabels(`${destination} 1-B、ただし色は青で`, pickB).rest).toBe('ただし色は青で');
  expect(readAnswerTo(questions, { picks: pickB, answerText: `${destination} 1-B。理由は後で書きます` }, 'T1265').words)
    .toBe('理由は後で書きます');
  // The answer line and the work's answer row keep the same words after a choice and its punctuation.
  expect(answerLine('1-B、ただし色は青で')).toBe('B ただし色は青で');
  expect(answerLine('1-B。理由は後で書きます')).toBe('B 理由は後で書きます');
  // Other marks the writing option and keeps only the words written after it.
  const other = readAnswerTo(questions, { answerText: `${destination} 1-other そもそも手順の記録が読めないや…UXの観点で考えて` }, 'T1265');
  expect([other.picks.get('1'), other.words]).toEqual(['1-other', 'そもそも手順の記録が読めないや…UXの観点で考えて']);
  // An older answer without picks still names its choice in the same words the server reads, so the label marks it and
  // the words after it remain the person's.
  const old = readAnswerTo(questions, { answerText: `${destination} 1-A 前の案のままで` }, 'T1265');
  expect([...old.picks]).toEqual([['1', '1-A']]);
  expect(old.words).toBe('前の案のままで');
});

test('Other and Stop stay marked alongside a recorded choice', () => {
  const questions = decideOf([{ decide_question: 'Why?' }, { decide_question: 'Continue?', decide_stop: 'End here.' },
    { decide_question: 'When?', decide_choices: [{ decide_choice: 'Later' }] }]);
  const answer = readAnswerTo(questions, { picks: [{ n: 3, choice: 'Later' }], answerText: '1-other 2-stop 3-Later My reason' }, 'T1');
  expect([...answer.picks.values()].sort()).toEqual(['1-other', '2-stop', '3-Later']);
  expect(answer.words).toBe('My reason');
});

test('an answer without picks marks the choice its words name, as History reads it', () => {
  const merge = decideOf([{ decide_question: 'マージしますか？', decide_choices: [
    { decide_choice: 'マージする' }, { decide_choice: '保留する' }] }]);
  const picked = readAnswerTo(merge, { answerText: 'T12（履歴の読み方） 1-マージする' }, 'T12');
  expect([...picked.picks]).toEqual([['1', '1-マージする']]);
  expect(picked.words).toBeNull();

  // A run-on word and the person's words after it are split at the choice's own word.
  const fix = decideOf([{ decide_question: 'どれにしますか？', decide_choices: [
    { decide_choice: '直してから' }, { decide_choice: '今すぐ' }] }]);
  const said = readAnswerTo(fix, { answerText: 'T12（履歴の読み方） 1-直してから あと、様子を見ます' }, 'T12');
  expect([...said.picks]).toEqual([['1', '1-直してから']]);
  expect(said.words).toBe('あと、様子を見ます');

  // A relayed answer's quote is the person's words: an empty picks still marks the choice the quote names, even when
  // the choice's own word carries punctuation.
  const make = decideOf([{ decide_question: 'どうしますか？', decide_choices: [
    { decide_choice: '作る。#446 は今マージ' }, { decide_choice: '作る。まとめてマージ' }, { decide_choice: '作らない。#446 だけマージ' }] }]);
  const relayed = readAnswerTo(make, { picks: [],
    answerText: '選択:「作る。まとめてマージ」。利用者の言葉:「1-作る。まとめてマージ」\nまとめて点検してからマージを伺ってください。', quote: '1-作る。まとめてマージ' }, 'T12');
  expect([...relayed.picks]).toEqual([['1', '1-作る。まとめてマージ']]);
  expect(relayed.words).toBeNull();

  // A quote cut after the choice's first word still names the choice, and leaves no words of its own.
  const reflect = decideOf([{ decide_question: '反映しますか？', decide_choices: [
    { decide_choice: 'マージしてこの PC に反映する' }, { decide_choice: 'マージを保留する' }] }]);
  const short = readAnswerTo(reflect, { quote: '1-マージしてこの',
    answerText: '選択:「マージしてこの PC に反映する」。...\n反映してください。' }, 'T12');
  expect([...short.picks]).toEqual([['1', '1-マージしてこの']]);
  expect(short.words).toBeNull();
});

test('a label naming no choice stays with the person\'s words', () => {
  const questions = decideOf([{ decide_question: 'どれにしますか？', decide_choices: [
    { decide_choice: 'マージする' }, { decide_choice: '保留する' }] }]);
  const unbacked = readAnswerTo(questions, { answerText: '1-わからない そのまま進めてください' }, 'T12');
  expect([unbacked.picks.size, unbacked.words]).toEqual([0, '1-わからない そのまま進めてください']);
});

test('an answer row without picks keeps the words of its labels', () => {
  // The work's answer row drew "1-取り込む" as empty when its answer carried no picks.
  expect(answerWithoutPicks('1-取り込む', [])).toBe('1-取り込む');
  expect(answerWithoutPicks('1-取り込む', undefined)).toBe('1-取り込む');
  // With the pick, the label is still taken off and the words after it remain.
  expect(answerWithoutPicks('1-取り込む そのまま', [{ n: 1, choice: '取り込む' }])).toBe('そのまま');
});
