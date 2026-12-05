import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useAnswerCueLifetime, useCueAnswer } from '../src/features/reader/answer-cue';

let press: ReturnType<typeof useCueAnswer>;
function Reader({ task = 'T1', disabled = false }: { task?: string; disabled?: boolean }) {
  useAnswerCueLifetime(task, 'task');
  press = useCueAnswer(disabled);
  return null;
}
const button = document.createElement('button');
// The input already holds the answer's chip: a pending press keeps it hidden until it is released.
const input = document.createElement('div');
input.dataset.labelEditor = '';
input.innerHTML = '<span data-answer-task="T1" data-answer-question="Q1" data-answer-n="1"><span>Option1</span></span>';
afterEach(() => { cleanup(); button.remove(); input.remove(); });
function pending() {
  document.body.append(button, input);
  press({ button, task: 'T1', question: 'Q1', n: '1', answer: 'Option1', adds: true });
  expect(document.querySelectorAll('[data-answer-cue-hidden]')).toHaveLength(1);
}

it('unmount releases a pending press before any chip has been drawn', () => {
  const reader = render(<Reader />);
  pending();
  reader.unmount();
  expect(document.querySelector('[data-answer-cue-hidden]')).toBeNull();
});

it('changing the reader task releases pending work without changing the new reader', () => {
  const reader = render(<Reader />);
  pending();
  reader.rerender(<Reader task="T2" />);
  expect(document.querySelector('[data-answer-cue-hidden]')).toBeNull();
  reader.unmount();
});

function Note({ ready }: { ready: (select: ReturnType<typeof useCueAnswer>) => void }) {
  ready(useCueAnswer(false));
  return null;
}

it('a note outside the reader owns its pending work and transfers it when another source answers the same question', () => {
  let first!: ReturnType<typeof useCueAnswer>, second!: ReturnType<typeof useCueAnswer>;
  const note = render(<Note ready={select => { first = select; }} />);
  const other = render(<Note ready={select => { second = select; }} />);
  document.body.append(button, input);
  const answer = { button, task: 'T1', question: 'Q1', n: '1', answer: 'Option1', adds: true };
  first(answer);
  second({ ...answer, answer: 'Option2' });
  expect(document.querySelectorAll('[data-answer-cue-hidden]')).toHaveLength(1);
  note.unmount();
  expect(document.querySelectorAll('[data-answer-cue-hidden]')).toHaveLength(1);
  other.unmount();
  expect(document.querySelector('[data-answer-cue-hidden]')).toBeNull();
});

it('locking the input releases a pending press before it can hide a committed answer', () => {
  const reader = render(<Reader />);
  pending();
  reader.rerender(<Reader disabled />);
  expect(document.querySelector('[data-answer-cue-hidden]')).toBeNull();
});

it('a chip the editor puts back while its flight is pending is hidden before it is painted', async () => {
  const reader = render(<Reader />);
  pending();
  input.innerHTML = '<span data-answer-task="T1" data-answer-question="Q1" data-answer-n="1"><span>Option1</span></span>';
  await Promise.resolve();
  expect(input.firstElementChild!.hasAttribute('data-answer-cue-hidden')).toBe(true);
  reader.unmount();
  expect(document.querySelector('[data-answer-cue-hidden]')).toBeNull();
});

it('a chip the editor reuses for another question is shown again', async () => {
  const reader = render(<Reader />);
  pending();
  const chip = input.firstElementChild!;
  chip.setAttribute('data-answer-question', 'Q2');
  await Promise.resolve();
  expect(chip.hasAttribute('data-answer-cue-hidden')).toBe(false);
  chip.setAttribute('data-answer-question', 'Q1');
  reader.unmount();
});

it('the copy of a replaced chip stays out of the body\'s own children, whose styles the whole page inherits', () => {
  input.innerHTML = '<span data-answer-task="T1" data-answer-question="Q1" data-answer-n="1"><span class="label-line">Option1</span></span>';
  const reader = render(<Reader />);
  pending();
  expect(document.querySelector('[data-cue-leaving] .label-line')).not.toBeNull();
  expect(document.querySelector('body > .label-line')).toBeNull();
  reader.unmount();
});
