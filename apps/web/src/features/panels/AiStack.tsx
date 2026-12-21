import { useId, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { AgentMark } from '@/components/ui/agent-mark';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { NativeSelect } from '@/components/ui/native-select';
import { Message } from '@/components/ui/message';
import { FieldError } from '@/components/ui/field';
import { useChoiceText } from '@/features/forms/choice-text';
import { cn } from '@/lib/utils';
import { defaultAgentOrder } from '@alpacawork/contract/agent-adapters';
import type { AgentDraft } from './agent-settings-draft';
import { coordinatorStart, startValues, moveRow, newStackRow, repeatedRow, rowChoices, stackIssues, withRowAgent, withRowValue, type StackIssue, type StackRowDraft } from './ai-stack-draft';

/** Which of the two workspace model orders a list edits: the one tasks run on (`aiStack`), or the input's (`coordinatorAiStack`). */
export type StackKind = 'tasks' | 'coordinator';
/** The id of each list's heading: the input's AI and the bar's limits open the settings onto theirs (openSettings' `focus`). */
export const stackHeadingId = (kind: StackKind) => `settings-ai-stack-${kind}`;
/** The heading each list is named by, where a refused save says which list it is. */
export const stackTitleKey = (kind: StackKind) => kind === 'tasks' ? 'agentSettings.aiStack.title' as const : 'agentSettings.coordinatorStack.title' as const;

const FOLDED_ROWS = 2;

/**
 * One AI stack: the rows its AIs run on, in order. The first is where they start (the default); when one is unavailable,
 * the next takes over. Each row is an agent and a value of each of its choices; the same
 * agent may stand on several rows with other models. A row the agents' settings no longer run says so here, as the
 * settings change, and keeps the save back. Both stacks are this one list; only their words differ.
 */
/** `refusedRows`, `refused`: what a save refused, by row ID or for the list as a whole, beside what the list finds itself. */
export function AiStack({ title, single, kind, rows, agents, onChange, refusedRows, refused, fixed }: {
  kind: StackKind; rows: StackRowDraft[]; agents: AgentDraft[]; onChange: (rows: StackRowDraft[]) => void;
  fixed?: boolean; title?: string; single?: boolean;
  refusedRows?: ReadonlyMap<string, string | undefined>; refused?: string;
}) {
  const { t } = useTranslation('panels');
  const issues = stackIssues(rows, agents);
  const hiddenRows = rows.slice(FOLDED_ROWS);
  const hiddenIssue = hiddenRows.some(row => refusedRows?.get(row.id) || issues.some(issue => issue.rowId === row.id));
  const [expanded, setExpanded] = useState(false);
  // A row brought into view for an error stays in view while the person fixes it.
  if (hiddenIssue && !expanded) setExpanded(true);
  const canFold = hiddenRows.length > 0;
  const folded = canFold && !expanded;
  const shown = folded ? rows.slice(0, FOLDED_ROWS + 1) : rows;
  const id = useId();
  const heading = title ? id : stackHeadingId(kind);
  const listId = `${heading}-rows`;
  const enabled = defaultAgentOrder(agents.filter(agent => agent.enabled !== false), agent => agent.name);
  const start = kind === 'coordinator' ? coordinatorStart : startValues;
  const added = newStackRow(agents, rows, start);
  // Where the focus goes after a change takes away what held it: a row just added is edited from its first choice (its
  // model); a row moved keeps the focus on its controls (the other arrow, once one end leaves none); a row removed hands
  // it to the next row's controls, or to the add button when none is left.
  const list = useRef<HTMLOListElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const [focus, setFocus] = useState<{ row: string | null; part: 'choice' | 'control' } | null>(null);
  useEffect(() => {
    if (!focus) return;
    setFocus(null);
    const rows = list.current?.querySelectorAll<HTMLElement>('[data-ai-stack-row-id]') ?? [];
    const row = Array.from(rows).find(element => element.dataset.aiStackRowId === focus.row);
    if (!row) { add.current?.focus(); return; }
    if (focus.part === 'choice') (row.querySelector<HTMLElement>('[data-ai-stack-choice] select') ?? row.querySelector<HTMLElement>('select'))?.focus();
    // A control the move made unusable still holds the focus for a moment (the other row moved past it): that is lost too.
    else if (!row.contains(document.activeElement) || (document.activeElement as HTMLButtonElement).disabled)
      row.querySelector<HTMLElement>('[data-ai-stack-controls] button:not(:disabled)')?.focus();
  }, [focus]);
  return <div className="flex flex-col gap-2">
    {/* Brought into view with room above it, so its edge stands clear of the tabs' rule. */}
    <section aria-labelledby={heading} data-ai-stack={kind} className="@container/ai-stack min-w-0 scroll-mt-4 rounded-lg border border-line bg-raised [--stack-peek:--spacing(11)] narrow:[--stack-peek:--spacing(18)]">
      <div className="px-4 pt-4 pb-3 narrow:px-3">
        {/* Focusable by the screen alone: the input's AI opens the settings onto it. */}
        <h3 id={heading} tabIndex={-1} className="text-base font-semibold">{title ?? t(stackTitleKey(kind))}</h3>
        {!title && <p className="mt-1 text-sm text-pretty text-muted [word-break:auto-phrase]">{t(kind === 'tasks' ? 'agentSettings.aiStack.lead' : 'agentSettings.coordinatorStack.lead')}</p>}
        {fixed && <p className="mt-1 text-sm text-muted">{t('agentSettings.aiStack.fixed')}</p>}
      </div>
      <ol id={listId} ref={list} aria-labelledby={heading} className="m-0 list-none p-0">
        {shown.map((row, index) => <StackRow key={row.id} row={row} index={index} count={rows.length} peek={folded && index === FOLDED_ROWS}
          canRemove={!row.automatic}
          agents={agents} enabled={enabled} start={start}
          issues={issues.filter(issue => issue.rowId === row.id)} refused={refusedRows?.get(row.id)} repeats={repeatedRow(rows, index, agents)}
          onChange={next => onChange(rows.map(was => was.id === row.id ? next : was))}
          onMove={by => {
            if (index + by >= FOLDED_ROWS) setExpanded(true);
            onChange(moveRow(rows, index, by));
            setFocus({ row: row.id, part: 'control' });
          }}
          onRemove={() => { onChange(rows.filter(was => was.id !== row.id)); setFocus({ row: (rows[index + 1] ?? rows[index - 1])?.id ?? null, part: 'control' }); }} />)}
      </ol>
      <div className="relative border-t border-line px-4 py-3 narrow:px-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {canFold && <Button type="button" variant="quiet" aria-expanded={!folded} aria-controls={listId} disabled={hiddenIssue}
            className={cn(folded && 'before:absolute before:inset-x-0 before:bottom-full before:h-(--stack-peek)')}
            onClick={() => setExpanded(folded)}>
            <Icon name={folded ? 'down' : 'up'} className="size-4" />
            {folded ? t('agentSettings.aiStack.showMore', { count: hiddenRows.length }) : t('agentSettings.aiStack.collapse')}
          </Button>}
          {(!single || !rows.length) && <Button ref={add} type="button" variant="outline" disabled={!added} data-ai-stack-add className={cn(canFold && 'ms-auto')}
            onClick={() => {
              if (!added) return;
              setExpanded(true);
              onChange([...rows, added]);
              setFocus({ row: added.id, part: 'choice' });
            }}>
            {t(rows.length ? 'agentSettings.aiStack.add' : 'agentSettings.aiStack.addFirst')}
          </Button>}
        </div>
        {refused && <FieldError className="mt-2">{refused}</FieldError>}
      </div>
    </section>
  </div>;
}

/**
 * One AI in the order: its place (the primary, or which fallback), the AI itself — its agent and the values it runs with,
 * on one line when there is room, and its controls at the end. In a narrow list the place and the controls head the row.
 * On a phone short choices share a line, and long values wrap inside their own box. A move the row cannot make keeps
 * its space so the controls line up. Row errors are shown below the choices and a refused value's box is marked.
 */
function StackRow({ row, index, count, peek, canRemove, agents, enabled, start, issues, refused, repeats, onChange, onMove, onRemove }: {
  row: StackRowDraft; index: number; count: number; peek: boolean; canRemove: boolean; agents: AgentDraft[]; enabled: AgentDraft[]; start: typeof startValues; issues: StackIssue[]; refused?: string;
  repeats: number | null; onChange: (row: StackRowDraft) => void; onMove: (by: -1 | 1) => void; onRemove: () => void;
}) {
  const { t } = useTranslation('panels');
  const text = useChoiceText();
  // A row is named by its role, which goes with its place: the controls and fields say it, the role shown is not read twice.
  const role = (at: number) => at === 0 ? t('agentSettings.aiStack.first') : t('agentSettings.aiStack.fallback', { n: at });
  const name = role(index);
  const agent = agents.find(each => each.name === row.agent);
  const listed = enabled.some(each => each.name === row.agent);
  const choices = agent ? rowChoices(agent, row.values) : [];
  const shown = (value: string | null) => value === null ? text(null) : value;
  const optionValue = (value: string | null) => value === null ? '-' : value;
  const issueText = (issue: StackIssue) => issue.kind === 'missing' ? t('agentSettings.aiStack.issue.missing', { agent: row.agent })

    : issue.kind === 'value' ? t('agentSettings.aiStack.issue.value', { row: text.row(issue.key), value: shown(issue.value), agent: row.agent }) : '';
  const move = (by: -1 | 1, can: boolean) => {
    const label = t(by < 0 ? 'agentSettings.aiStack.up' : 'agentSettings.aiStack.down', { role: name });
    return <Button type="button" variant="quiet" size="bar" disabled={!can} aria-label={label} title={label} className="disabled:invisible"
      onClick={() => onMove(by)}><Icon name={by < 0 ? 'up' : 'down'} className="size-4" /></Button>;
  };
  const invalid = issues.some(issue => issue.kind !== 'value') || !!refused;
  return <li data-ai-stack-row={row.agent} data-ai-stack-row-id={row.id} data-invalid={issues.length || refused ? '' : undefined} data-repeats={repeats === null ? undefined : repeats + 1}
    inert={peek || undefined} aria-hidden={peek || undefined}
    className={cn('flex flex-wrap items-start gap-x-3 gap-y-1 border-t border-line px-4 py-2.5 narrow:px-3',
      peek && 'h-(--stack-peek) overflow-hidden opacity-60 mask-[linear-gradient(to_bottom,black_40%,transparent)]')}>
    <span aria-hidden className={cn('flex h-control-md min-w-12 flex-none items-center whitespace-nowrap @max-[36.5rem]/ai-stack:flex-1', index === 0 ? 'font-semibold' : 'text-muted')}>{name}</span>
    <div className="flex min-w-0 flex-1 flex-col gap-1.5 @max-[36.5rem]/ai-stack:order-last @max-[36.5rem]/ai-stack:basis-full">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 narrow:items-stretch narrow:gap-2">
        <StackSelect
          leading={<AgentMark name={row.agent} className="pointer-events-none size-4 flex-none" />}
          selectedText={row.agent} value={row.agent} aria-invalid={invalid || undefined}
          aria-label={t('agentSettings.aiStack.agentFor', { role: name })}
          onChange={event => { const next = agents.find(each => each.name === event.target.value); if (next) onChange(withRowAgent(next, row, start)); }}>
          {!listed && <option value={row.agent}>{row.agent}</option>}
          {enabled.map(each => <option key={each.id} value={each.name}>{each.name}</option>)}
        </StackSelect>
        {choices.map(({ key, value, refused, candidates }) => <StackSelect key={key} choice={key}
          leading={<span className="ps-2.5 font-mono text-xs text-soft narrow:max-w-24 narrow:shrink-0 narrow:ps-0 narrow:[overflow-wrap:anywhere]">{key}</span>}
          selectedText={shown(value)} value={optionValue(value)} aria-invalid={refused || undefined}
          aria-label={t('agentSettings.aiStack.valueFor', { role: name, row: text.row(key) })}
          onChange={event => onChange(withRowValue(row, key, event.target.value === '-' ? null : event.target.value, agent))}>
          {/* A refused value stays visible with the error until the user chooses a replacement. */}
          {refused && <option value={optionValue(value)}>{shown(value)}</option>}
          {candidates.map(each => <option key={optionValue(each)} value={optionValue(each)}>{shown(each)}</option>)}
        </StackSelect>)}
      </div>
      {(issues.length > 0 || refused || repeats !== null) && <div className="flex flex-col gap-1">
        {issues.map((issue, at) => <FieldError key={at}>{issueText(issue)}</FieldError>)}
        {refused && <FieldError>{refused}</FieldError>}
        {repeats !== null && <Message size="line" tone="info" quiet title={t('agentSettings.aiStack.repeated', { role: role(repeats) })} />}
      </div>}
    </div>
    {/* Moving is kept apart from removing, which ends the row. */}
    <div data-ai-stack-controls className="flex h-control-md flex-none items-center narrow:h-11">
      {move(-1, index > 0)}{move(1, index < count - 1)}
      <Button type="button" variant="quiet" size="bar" className="ms-2" aria-label={t('agentSettings.aiStack.remove', { role: name })} title={t('agentSettings.aiStack.remove', { role: name })}
        disabled={!canRemove} onClick={onRemove}><Icon name="close" className="size-4" /></Button>
    </div>
  </li>;
}


// Native selects display their selected option on a single line. On phones the separate text sets the box's size
// and wraps when needed. The native control still covers the entire box and owns focus, input and the system menu.
function StackSelect({ leading, choice, selectedText, ...select }: ComponentProps<typeof NativeSelect> & {
  leading: ReactNode;
  choice?: string;
  selectedText: string;
}) {
  const textStyle = choice ? 'font-mono' : 'font-semibold';
  const muted = select.value === '-' && !!choice;
  return <label data-ai-stack-choice={choice}
    className={cn('flex h-control-md max-w-full min-w-0 items-center rounded-sm border border-line hover:border-lit-line has-[:focus-visible]:[outline:1px_solid_var(--muted)] has-[:focus-visible]:[outline-offset:2px]',
      choice ? '' : 'gap-1.5 ps-2.5 @max-[36.5rem]/ai-stack:basis-full',
      'narrow:relative narrow:h-auto narrow:min-h-11 narrow:grow narrow:basis-auto narrow:gap-[5px] narrow:py-1.5 narrow:ps-2 narrow:pe-[22px]',
      select['aria-invalid'] && 'border-warn hover:border-warn')}>
    {leading}
    <span aria-hidden="true" className={cn('hidden min-w-0 text-base [overflow-wrap:anywhere] narrow:block', textStyle, muted && 'text-soft')}>{selectedText}</span>
    <Icon name="down" aria-hidden="true" className="pointer-events-none absolute end-1.5 top-1/2 hidden size-3 -translate-y-1/2 narrow:block" />
    <NativeSelect {...select} className={cn('h-full min-h-0 min-w-0 border-0 bg-transparent pe-1.5 [field-sizing:content] focus-visible:outline-none',
      choice ? 'ps-1.5' : 'ps-0', textStyle, muted && 'text-soft',
      'narrow:absolute narrow:inset-0 narrow:w-full narrow:text-md narrow:opacity-0')} />
  </label>;
}
