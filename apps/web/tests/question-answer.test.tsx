import { expect, test } from 'vitest';
import { decideOf, readAnswerTo } from '../src/domain/questions';

test('a closed question marks the choices its answer named, reads the words it was written with, or its old text as it is', () => {
  const questions = decideOf([
    { decide_question: 'Where to save?', decide_choices: [{ decide_choice: 'Keep the original' }, { decide_choice: 'Change it' }] },
    { decide_question: 'Which note?', decide_choices: [{ decide_choice: 'Short' }, { decide_choice: 'Long' }] },
  ]);
  // The choice the answer named is marked; the words after its label are the person's own.
  const picked = readAnswerTo(questions, { picks: [{ n: 1, choice: 'Keep the original' }], answerText: '1-Keep\nKeep it as it is.' });
  expect([...picked.picks]).toEqual([['1', 'Keep the original']]);
  expect([picked.words, picked.raw]).toEqual(['Keep it as it is.', null]);
  // An answer outside the choices marks none and keeps the words it was written with.
  const other = readAnswerTo(questions, { answerText: '1-other Make a backup first.' });
  expect([other.picks.size, other.words, other.raw]).toEqual([0, 'Make a backup first.', null]);
  // An answer from before picks were read cannot mark a choice: its fixed text stands whole.
  const old = readAnswerTo(questions, { answerText: '1-Keep' });
  expect([old.picks.size, old.words, old.raw]).toEqual([0, null, '1-Keep']);
});
