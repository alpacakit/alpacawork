import type { FieldItem } from '@alpacawork/contract';
import type { SdkQuestionItem } from '@alpacawork/contract/automation-program';

const optional = (value: unknown) => typeof value === 'string' && value.trim() ? value : null;

/** A question's stored `decide` items as programs read them, in one shape for events and tasks.get. */
export const questionItems = (decide: readonly FieldItem[]): SdkQuestionItem[] => decide.map(item => ({
  kind: item.decide_kind === 'accept' ? 'accept' : 'choose',
  text: String(item.decide_question ?? ''),
  note: optional(item.decide_note),
  choices: ((item.decide_choices ?? []) as FieldItem[]).map(choice => ({
    name: String(choice.decide_choice ?? ''),
    description: optional(choice.decide_choice_detail),
    recommended: optional(choice.decide_choice_recommended),
  })),
  stop: optional(item.decide_stop),
}));
