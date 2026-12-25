import { useId, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { AddButton } from '@/components/settings/AddButton';
import { AgentMark } from '@/components/ui/agent-mark';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { NativeSelect } from '@/components/ui/native-select';
import { toolbarField } from '@/components/ui/input';
import { Message } from '@/components/ui/message';
import { FieldError } from '@/components/ui/field';
import { useChoiceText } from '@/features/forms/choice-text';
import { cn } from '@/lib/utils';
import { defaultAgentOrder } from '@alpacawork/contract/agent-adapters';
import type { AgentDraft } from './agent-settings-draft';
import { coordinatorStart, startValues, moveRow, newStackRow, repeatedRow, rowChoices, rowValues, stackIssues, withRowAgent, withRowValue, type StackIssue, type StackRowDraft } from './ai-stack-draft';
import { useListMotion } from '@/lib/motion';
import { useRowDrag } from '@/lib/row-drag';

/** Which of the two workspace model orders a list edits: the one tasks run on, or the input's. */
export type StackKind = 'tasks' | 'coordinator';

/** The columns every row of a wide list shares: place, agent, model, effort, the other choices, remove. */
const COLUMNS = '@min-[36.5rem]/ai-stack:grid @min-[36.5rem]/ai-stack:grid-cols-[auto_auto_minmax(0,1fr)_auto_auto_auto] @min-[36.5rem]/ai-stack:gap-x-2';
const COLUMN_ROW = '@min-[36.5rem]/ai-stack:col-span-full @min-[36.5rem]/ai-stack:grid @min-[36.5rem]/ai-stack:grid-cols-subgrid';

/** A card of the model settings: its name, a line on how it is used, and what it holds. */
export function StackCard({ title, lead, action, children, ...section }: ComponentProps<'section'> & {
  title: string; lead?: string; action?: ReactNode;
}) {
  const heading = useId();
  return <section aria-labelledby={heading} {...section} className="@container/ai-stack min-w-0 frame-box-0 frame-lined border-line bg-raised">
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 p-3">
      <div className="min-w-0">
        <h3 id={heading} className="text-base font-semibold">{title}</h3>
        {lead && <p className="mt-type-close text-sm text-pretty text-muted [word-break:auto-phrase]">{lead}</p>}
      </div>
      {action}
    </div>
    {children}
  </section>;
}

/** How a place in the order is called: the primary, or which fallback. */
export function useStackRole() {
  const { t } = useTranslation('panels');
  return (at: number) => at === 0 ? t('agentSettings.aiStack.first') : t('agentSettings.aiStack.fallback', { n: at });
}

/**
 * One AI stack: the rows its AIs run on, in order. The first is where they start; when one is unavailable, the next takes
 * over. Each row is an agent and a value of each of its choices; the same agent may stand on several rows with other
 * models. A row is moved by its place at the start: dragged, or with the arrow keys. A row the agents' settings no longer
 * run says so here, as the settings change, and keeps the save back. `footer` stands under the list, in the same card.
 */
export function AiStack({ title, lead, single, kind, rows, agents, excluded, onChange, footer }: {
  kind: StackKind; rows: StackRowDraft[]; agents: AgentDraft[]; onChange: (rows: StackRowDraft[]) => void;
  title: string; lead?: string; single?: boolean; footer?: ReactNode;
  /** Whether a row stands on the list and is still never used, as the order's exclusions name it. */
  excluded?: (row: StackRowDraft) => boolean;
}) {
  const { t } = useTranslation('panels');
  const role = useStackRole();
  const issues = stackIssues(rows, agents);
  const enabled = defaultAgentOrder(agents.filter(agent => agent.enabled !== false), agent => agent.name);
  const start = kind === 'coordinator' ? coordinatorStart : startValues;
  const added = newStackRow(agents, rows, start);
  // Where the focus goes after a change takes away what held it: a row just added is edited from its first choice (its
  // model); a row moved keeps the focus on its place; a row removed hands it to the next row, or to the add button.
  const list = useRef<HTMLOListElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const [focus, setFocus] = useState<{ row: string | null; part: 'choice' | 'move' | 'remove' } | null>(null);
  const [moved, setMoved] = useState('');
  useEffect(() => {
    if (!focus) return;
    setFocus(null);
    const items = list.current?.querySelectorAll<HTMLElement>('[data-ai-stack-row-id]') ?? [];
    const row = Array.from(items).find(element => element.dataset.aiStackRowId === focus.row);
    const target = !row ? add.current : focus.part === 'choice'
      ? row.querySelector<HTMLElement>('[data-ai-stack-choice] select') ?? row.querySelector<HTMLElement>('select')
      : row.querySelector<HTMLElement>(`[data-ai-stack-${focus.part}]:not(:disabled)`);
    target?.focus();
  }, [focus]);
  const move = (id: string, to: number) => {
    const from = rows.findIndex(row => row.id === id);
    if (from < 0 || from === to || to < 0 || to >= rows.length) return;
    onChange(moveRow(rows, from, to));
    setMoved(t('agentSettings.aiStack.moved', { agent: rows[from]!.agent, role: role(to) }));
    setFocus({ row: id, part: 'move' });
  };
  const drag = useRowDrag(list, move);
  useListMotion(list, [rows.map(row => row.id).join()], undefined, undefined, { keepsReading: true });
  return <StackCard title={title} lead={lead} data-ai-stack={kind}>
    <div className={COLUMNS}>
      {rows.length > 0 && <div aria-hidden className={cn(COLUMN_ROW, 'px-3 pb-1 text-xs text-muted @max-[36.5rem]/ai-stack:hidden')}>
        <span className="col-start-2 ps-3">{t('agentSettings.aiStack.agent')}</span>
        <ChoiceName name="model" className="col-start-3 ps-3" />
        <ChoiceName name="effort" className="col-start-4 ps-3" />
      </div>}
      <ol ref={list} aria-label={title} className={cn('relative m-0 list-none p-0 [overflow-anchor:none]', COLUMN_ROW)}>
        {rows.map((row, index) => <StackRow key={row.id} row={row} place={drag.place(index)} movable={rows.length > 1}
          agents={agents} enabled={enabled} start={start}
          issues={issues.filter(issue => issue.rowId === row.id)} repeats={repeatedRow(rows, index, agents)} excluded={!!excluded?.(row)}
          onChange={next => onChange(rows.map(was => was.id === row.id ? next : was))}
          drag={drag.row(row.id, index)} handle={drag.handle(row.id, index)} dragging={drag.active}
          onStep={by => move(row.id, index + by)}
          onRemove={() => { onChange(rows.filter(was => was.id !== row.id)); setFocus({ row: (rows[index + 1] ?? rows[index - 1])?.id ?? null, part: 'remove' }); }} />)}
      </ol>
    </div>
    {(!single || !rows.length) && <div className="border-t border-line p-3">
      <AddButton ref={add} disabled={!added} data-ai-stack-add
        onClick={() => {
          if (!added) return;
          onChange([...rows, added]);
          setFocus({ row: added.id, part: 'choice' });
        }}>
        {t(rows.length ? 'agentSettings.aiStack.add' : 'agentSettings.aiStack.addFirst')}
      </AddButton>
    </div>}
    {footer}
    <span role="status" className="sr-only">{moved}</span>
  </StackCard>;
}

function ChoiceName({ name, className }: { name: string; className?: string }) {
  return <span className={className}>{useChoiceText().row(name)}</span>;
}

/**
 * One AI in the order: its place (the primary, or which fallback), which is also what moves it, then its agent and the
 * values it runs with, each under the list's column. In a narrow list the place and the remove button head the row, each
 * value names itself, short choices share a line, and long values wrap inside their own box. Row errors stand below the
 * choices and a refused value's box is marked.
 */
function StackRow({ row, place, movable, agents, enabled, start, issues, repeats, excluded, onChange, drag, handle, dragging, onStep, onRemove }: {
  row: StackRowDraft; place: number; movable: boolean; agents: AgentDraft[]; enabled: AgentDraft[]; start: typeof startValues; issues: StackIssue[];
  repeats: number | null; excluded: boolean; onChange: (row: StackRowDraft) => void; drag: ComponentProps<'li'>; handle: ComponentProps<'button'>; dragging: boolean;
  onStep: (by: -1 | 1) => void; onRemove: () => void;
}) {
  const { t } = useTranslation('panels');
  const text = useChoiceText();
  const role = useStackRole();
  // A row is named by its role, which goes with its place; while one is dragged, with the place each would take.
  const name = role(place);
  const agent = agents.find(each => each.name === row.agent);
  const listed = enabled.some(each => each.name === row.agent);
  const choices = agent ? rowChoices(agent, rowValues(row)) : [];
  const others = choices.filter(({ key }) => key !== 'model' && key !== 'effort');
  const shown = (value: string | null) => value === null ? text(null) : value;
  const optionValue = (value: string | null) => value === null ? '-' : value;
  const issueText = (issue: StackIssue) => issue.kind === 'missing' ? t('agentSettings.aiStack.issue.missing', { agent: row.agent })
    : t('agentSettings.aiStack.issue.value', { row: text.row(issue.key), value: shown(issue.value), agent: row.agent });
  const invalid = issues.some(issue => issue.kind !== 'value');
  const choice = (key: string, className?: string) => {
    const found = choices.find(each => each.key === key);
    if (!found) return null;
    const { value, refused, candidates } = found;
    return <StackSelect key={key} choice={key} className={className} name={text.row(key)} named={others.includes(found)}
      selectedText={shown(value)} value={optionValue(value)} aria-invalid={refused || undefined}
      aria-label={t('agentSettings.aiStack.valueFor', { role: name, row: text.row(key) })}
      onChange={event => onChange(withRowValue(row, key, event.target.value === '-' ? null : event.target.value, agent))}>
      {/* A refused value stays visible with the error until the user chooses a replacement. */}
      {refused && <option value={optionValue(value)}>{shown(value)}</option>}
      {candidates.map(each => <option key={optionValue(each)} value={optionValue(each)}>{shown(each)}</option>)}
    </StackSelect>;
  };
  const placeStyle = cn('flex h-(--control) items-center gap-2 whitespace-nowrap', place === 0 ? 'font-semibold' : 'text-muted');
  return <li {...drag} data-motion-key={row.id} data-ai-stack-row={row.agent} data-ai-stack-row-id={row.id} data-invalid={issues.length ? '' : undefined} data-repeats={repeats === null ? undefined : repeats + 1}
    className={cn('relative flex flex-wrap items-start gap-2 border-t border-line bg-raised px-3 py-2', COLUMN_ROW,
      'data-dragged:z-10 data-dragged:rounded-control data-dragged:border-transparent data-dragged:shadow-float data-dragged:outline data-dragged:outline-lit-line', dragging && 'select-none')}>
    <div className="col-start-1 @max-[36.5rem]/ai-stack:grow @max-[36.5rem]/ai-stack:basis-[calc(100%-4rem)]">
      {movable ? <button type="button" {...handle} data-ai-stack-move
        aria-label={t('agentSettings.aiStack.move', { role: name })} title={t('agentSettings.aiStack.moveHint')}
        className={cn(placeStyle, 'touch-target-y hang-start touch-none rounded-control pe-2 enabled:cursor-grab enabled:hover:bg-hover enabled:active:cursor-grabbing')}
        onKeyDown={event => {
          const by = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
          if (!by) return;
          event.preventDefault();
          onStep(by);
        }}><Icon name="dragHandle" className="size-3.5 flex-none text-soft" />{name}</button>
        : <span className={placeStyle}>{name}</span>}
    </div>
    <StackSelect className="col-start-2 @max-[36.5rem]/ai-stack:order-1"
      mark={<AgentMark name={row.agent} className="pointer-events-none size-4 flex-none" />}
      selectedText={row.agent} value={row.agent} aria-invalid={invalid || undefined}
      aria-label={t('agentSettings.aiStack.agentFor', { role: name })}
      onChange={event => { const next = agents.find(each => each.name === event.target.value); if (next) onChange(withRowAgent(next, row, start)); }}>
      {!listed && <option value={row.agent}>{row.agent}</option>}
      {enabled.map(each => <option key={each.id} value={each.name}>{each.name}</option>)}
    </StackSelect>
    {choice('model', 'col-start-3 @max-[36.5rem]/ai-stack:order-1')}
    {choice('effort', 'col-start-4 @max-[36.5rem]/ai-stack:order-1')}
    {others.length > 0 && <div className="col-start-5 flex min-w-0 flex-wrap gap-2 @max-[36.5rem]/ai-stack:order-1 @max-[36.5rem]/ai-stack:contents">
      {others.map(({ key }) => choice(key, '@max-[36.5rem]/ai-stack:order-1'))}
    </div>}
    <Button type="button" variant="quiet" size="icon" className="col-start-6" data-ai-stack-remove
      aria-label={t('agentSettings.aiStack.remove', { role: name })} title={t('agentSettings.aiStack.remove', { role: name })}
      disabled={row.automatic} onClick={onRemove}><Icon name="close" className="size-4" /></Button>
    {(issues.length > 0 || repeats !== null || excluded) && <div className="col-start-2 -col-end-1 flex flex-col gap-1 @max-[36.5rem]/ai-stack:order-1 @max-[36.5rem]/ai-stack:basis-full">
      {issues.map((issue, at) => <FieldError key={at}>{issueText(issue)}</FieldError>)}
      {excluded && <Message size="line" tone="info" quiet title={t('agentSettings.aiStack.excluded')} />}
      {repeats !== null && !excluded && <Message size="line" tone="info" quiet title={t('agentSettings.aiStack.repeated', { role: role(repeats) })} />}
    </div>}
  </li>;
}

// Native selects display their selected option on a single line. On phones the separate text sets the box's size
// and wraps when needed. The native control still covers the entire box and owns focus, input and the system menu;
// a select takes no `touch-target` mark, so it is itself as tall as a finger's reach, past the box's face. It stays
// unseen while it cannot be used too, where the box dims in its place, so its words are never drawn over the box's.
/** `named`: says its choice's name in every width, having no column of its own; the others do only where columns end. */
function StackSelect({ mark, choice, name, named, selectedText, className, ...select }: ComponentProps<typeof NativeSelect> & {
  mark?: ReactNode;
  choice?: string;
  name?: string;
  named?: boolean;
  selectedText: string;
}) {
  const textStyle = choice ? '' : 'font-medium';
  const muted = select.value === '-' && !!choice;
  return <label data-ai-stack-choice={choice}
    className={cn(toolbarField, 'relative flex max-w-full min-w-0 items-center gap-1.5 ps-3 not-focus-within:hover:border-lit-line',
      'narrow:h-auto narrow:min-h-(--control) narrow:grow narrow:basis-auto narrow:py-1 narrow:pe-8 narrow:has-[select:disabled]:opacity-50',
      select['aria-invalid'] && 'border-warn not-focus-within:hover:border-warn', className)}>
    {mark}
    {name && <span className={cn('flex-none text-xs text-muted', !named && '@min-[36.5rem]/ai-stack:hidden')}>{name}</span>}
    <span aria-hidden="true" className={cn('hidden min-w-0 text-base [overflow-wrap:anywhere] narrow:block', textStyle, muted && 'text-soft')}>{selectedText}</span>
    <Icon name="down" aria-hidden="true" className="pointer-events-none absolute end-2.5 top-1/2 hidden size-3 -translate-y-1/2 narrow:block" />
    <NativeSelect {...select} className={cn('h-full min-h-0 w-full min-w-0 border-0 bg-transparent ps-0 [field-sizing:content]',
      textStyle, muted && 'text-soft', 'narrow:absolute narrow:inset-x-0 narrow:top-[min(0px,calc((100%-var(--touch-size))/2))] narrow:h-[max(100%,var(--touch-size))] narrow:text-md narrow:opacity-0 narrow:disabled:opacity-0')} />
  </label>;
}
