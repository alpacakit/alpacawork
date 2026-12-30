import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { DisclosureBody } from '@/components/ui/disclosure';
import { useTranslation } from 'react-i18next';
import { AGENT_ADAPTERS, BUILTIN_ADAPTER_IDS, defaultAgentOrder } from '@alpacawork/contract/agent-adapters';
import { AgentMark } from '@/components/ui/agent-mark';
import { SettingList } from '@/components/settings/SettingList';
import { SettingDisclosure } from '@/components/settings/SettingDisclosure';
import { SettingSection } from '@/components/settings/SettingSection';
import { AddButton } from '@/components/settings/AddButton';
import { Button } from '@/components/ui/button';
import { FieldError, FieldHint } from '@/components/ui/field';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { SettingRow } from '@/components/settings/SettingRow';
import { SettingOpenRow } from '@/components/settings/SettingOpenRow';
import { AgentSettingsDisabled } from './agent-settings-editing';
import { cn } from '@/lib/utils';
import { Tag } from '@/components/ui/tag';
import type { AgentModelLists } from '@alpacawork/contract';
import { AgentModelSettings, type SavedAgent } from './AgentModelSettings';
import { DuplicateAgentDialog, RemoveAgentDialog } from './DuplicateAgentDialog';
import { AgentSettingsOptions } from './AgentSettingsOptions';
import { AddAgentControl, AgentDefaultMark, AgentExtraFields } from './AgentSettingsExtras';
import { AgentExecutableRow, AgentNoticeLine, useAgentObservations } from './AgentSettingsExecutable';
import { type ReportedContext } from './AgentSettingsContext';
import { agentDraftIssueText } from './agent-settings-issues';
import { useOpenOnIssue } from './use-open-on-issue';
import { agentOptionsVersion } from './agent-options-version';
import { draftAdapter, editDraftParam, followsDefaultParam, isCustomAgent, isDefaultParam, isOptionalDraftParam, modelParam, readableOffer, newAgentDraft, resetDraftParam, unusedParamReason, type AgentDraft, type AgentDraftIssue, type AgentsDraft, type ParamRowDraft } from './agent-settings-draft';

export type AgentSettingsHandle = { focus: () => void };
/** The fields whose errors stand under the agent itself, open or closed; every other field's stand inside it. */
const ON_AGENT: ReadonlySet<AgentDraftIssue['field']> = new Set(['name', 'adapter', 'enabled', 'without']);

function ParamRows({ agent, onChange, issues, nextId }: {
  agent: AgentDraft; onChange: (agent: AgentDraft) => void; issues: AgentDraftIssue[]; nextId: () => string;
}) {
  const { t } = useTranslation('panels');
  const id = useId();
  const adapter = draftAdapter(agent);
  const update = (row: ParamRowDraft) => onChange({ ...agent, params: agent.params.map(was => was.id === row.id ? row : was) });
  const rowErrors = (row: ParamRowDraft, field: 'key' | 'values') => issues.filter(issue => issue.rowId === row.id && issue.field === field).map(issue => agentDraftIssueText(issue, t, agent)).join('\n');
  return <SettingRow id={id} group label={t('agentSettings.choices')} hint={t('agentSettings.choicesHint')} layout="editor">
    <div role="group" aria-labelledby={`${id}-label`} className="min-w-0">
      <div className="grid grid-cols-[8rem_minmax(0,1fr)_2rem] gap-2 narrow:grid-cols-[fit-content(5.5rem)_minmax(0,1fr)_2rem]">
        <div className="col-span-full grid grid-cols-subgrid text-sm text-muted">
          <span>{t('agentSettings.key')}</span><span className="col-span-2">{t('agentSettings.values')}</span>
        </div>
        {agent.params.filter(row => row !== modelParam(agent)).map(row => {
        const fixed = row.originalKey !== undefined && isDefaultParam(agent, row.originalKey);
        // A default with no values (an adapter that suggests none) has nothing to follow or restore.
        const followable = fixed && !!adapter && (AGENT_ADAPTERS[adapter].defaultParams[row.key]?.length ?? 0) > 0;
        const unused = unusedParamReason(agent, row.key);
        const rowId = `${id}-${row.id}`;
        return <div key={row.id} className="col-span-full grid grid-cols-subgrid items-start">
          <div className="min-w-0">
            {fixed ? <label htmlFor={`${rowId}-values`} className="block px-2 py-2 font-mono">{row.key}</label>
              : <Input id={`${rowId}-key`} aria-label={t('agentSettings.key')} className="font-mono narrow:px-1 narrow:text-sm" aria-invalid={!!rowErrors(row, 'key')}
                aria-describedby={rowErrors(row, 'key') ? `${rowId}-key-error` : undefined} value={row.key} onChange={event => update(editDraftParam(row, { key: event.target.value }))} />}
            {rowErrors(row, 'key') && <FieldError id={`${rowId}-key-error`}>{rowErrors(row, 'key')}</FieldError>}
          </div>
          <div className={cn('min-w-0', fixed && 'col-span-2')}>
            <Textarea id={`${rowId}-values`} aria-label={t('agentSettings.paramValues', { key: row.key })} rows={1}
              placeholder={isOptionalDraftParam(agent, row.key) ? t('agentSettings.emptyOptional') : undefined}
              className="min-h-(--control) resize-none py-1 [field-sizing:content]" aria-invalid={!!rowErrors(row, 'values')}
              aria-describedby={rowErrors(row, 'values') ? `${rowId}-values-error` : unused ? `${rowId}-unused` : undefined}
              value={row.values} onChange={event => update(editDraftParam(row, { values: event.target.value }))} />
            {rowErrors(row, 'values') && <FieldError id={`${rowId}-values-error`}>{rowErrors(row, 'values')}</FieldError>}
            {unused && <FieldHint id={`${rowId}-unused`} className="mt-1">{t(unused === 'adapter' ? 'agentSettings.unusedAdapter' : 'agentSettings.unusedOptions')}</FieldHint>}
            {followable && <AgentDefaultMark isDefault={followsDefaultParam(agent, row)} name={row.key} field={`${rowId}-values`}
              onRestore={() => onChange(resetDraftParam(agent, row.id))} />}
          </div>
          {!fixed && <Button type="button" variant="quiet" size="icon" aria-label={t('agentSettings.removeRow', { key: row.key })}
            onClick={() => onChange({ ...agent, params: agent.params.filter(was => was.id !== row.id) })}><Icon name="close" className="size-4" /></Button>}
        </div>;
      })}
      </div>
      <AddButton className="mt-2" onClick={() => onChange({ ...agent, params: [...agent.params, { id: nextId(), key: '', values: '' }] })}>{t('agentSettings.addRow')}</AddButton>
      {issues.filter(issue => (issue.field === 'key' || issue.field === 'values') && !issue.rowId).map((issue, index) => <FieldError key={index}>{agentDraftIssueText(issue, t, agent)}</FieldError>)}
    </div>
  </SettingRow>;
}

function AgentSettingsCard({ agent, onChange, onRemove, issues, nextId, environmentFile, reportedContext, refresh, onEdit, showOpened, savedAgent, ref }: {
  agent: AgentDraft; onChange: (agent: AgentDraft) => void; onRemove?: () => void;
  issues: AgentDraftIssue[]; nextId: () => string; environmentFile: string | undefined; reportedContext: ReportedContext;
  refresh?: Parameters<typeof AgentModelSettings>[0]['refresh']; onEdit: () => void; showOpened?: boolean; savedAgent?: SavedAgent;
  ref?: Ref<AgentSettingsHandle>;
}) {
  const { t } = useTranslation('panels');
  const id = useId();
  // Every card opens closed, so the section reads as a list of agents; a refused save opens the one with the problem.
  const [expanded, setExpanded] = useState(!!showOpened);
  const section = useRef<HTMLElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (!focusRequest || !expanded) return;
    // Wait until the disclosure and any containing form disclosure are visible.
    const frame = requestAnimationFrame(() => {
      const target = section.current?.querySelector<HTMLElement>('input[aria-invalid="true"], textarea[aria-invalid="true"]')
        ?? section.current?.querySelector<HTMLElement>('[data-slot="field-error"]');
      if (target) { if (!target.matches('input, textarea')) target.tabIndex = -1; target.focus(); }
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, expanded]);
  useEffect(() => {
    if (!showOpened) return;
    const frame = requestAnimationFrame(() => {
      section.current?.scrollIntoView?.({ block: 'start' });
      section.current?.querySelector<HTMLElement>('button[aria-expanded]')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [showOpened]);
  const adapter = draftAdapter(agent);
  const custom = isCustomAgent(agent, adapter);
  const version = agentOptionsVersion(agent);
  // An error says itself where it is: under the closed or open agent, among its models, or in the launch settings.
  const within = issues.filter(issue => !ON_AGENT.has(issue.field));
  const launchIssue = within.some(issue => issue.field !== 'context' && (!issue.rowId || issue.rowId !== modelParam(agent)?.id));
  const [launchOpen, setLaunchOpen] = useOpenOnIssue(launchIssue);
  useImperativeHandle(ref, () => ({ focus() {
    setExpanded(true);
    if (launchIssue) setLaunchOpen(true);
    setFocusRequest(value => value + 1);
  } }), [launchIssue, setLaunchOpen]);
  const starts = readableOffer(agent)?.model?.initial;
  // A disabled agent's words take the soft grey, which keeps them readable: they are read to choose which to turn on.
  // Its logo stays as it is (AgentMark), and the switch beside says off.
  const disabled = agent.enabled === false;
  const off = disabled ? 'text-soft' : undefined;
  return <section ref={section} aria-labelledby={`${id}-heading`} data-agent-name={agent.name} className="min-w-0">
    {/* A disabled agent's model is unseen and keeps its place, so the switch moves nothing in its row. */}
    <SettingOpenRow summary={starts && <span title={starts} className={cn('block max-w-[34cqi] truncate', disabled && 'invisible')}>{starts}</span>}
      control={<Switch id={`${id}-enabled`} checked={agent.enabled !== false} onCheckedChange={enabled => onChange({ ...agent, enabled })}
        aria-label={t('agentSettings.useAgent', { name: agent.name })} />}
      toggle={{ open: expanded, onToggle: () => setExpanded(value => !value), controls: `${id}-body`,
        label: t(expanded ? 'agentSettings.collapse' : 'agentSettings.expand', { name: agent.name }) }}>
      <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2">
        <span className="flex h-lh items-center"><AgentMark name={agent.name} kind={adapter ?? undefined} roomy /></span>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <h3 id={`${id}-heading`} className="flex min-h-lh items-center text-base font-normal [overflow-wrap:anywhere]">
            <span className={cn('cap-box', off)}>{agent.name}</span></h3>
          {adapter && adapter !== agent.name && <span className={cn('whitespace-nowrap text-sm', off ?? 'text-muted')}>{t('agentSettings.kind', { adapter })}</span>}
          {custom && <Tag>{t('agentModels.custom')}</Tag>}
          {agent.options && <Tag>{t('agentSettings.edited')}</Tag>}
        </div>
        <div className="col-start-2 mt-type-close text-sm empty:hidden"><AgentNoticeLine agent={agent} /></div>
      </div>
    </SettingOpenRow>
    {/* What an opened agent holds is a list of its own rows, set in under its name: its lines start further in than
        the line that parts it from the next agent. */}
    <DisclosureBody id={`${id}-body`} open={expanded} release><SettingList className="ms-6">
      <AgentModelSettings agent={agent} onChange={onChange} refresh={refresh} onEdit={onEdit} savedAgent={savedAgent} issues={issues} reported={reportedContext} />
      <SettingDisclosure eager open={launchOpen} onOpenChange={setLaunchOpen} summary={t('agentSettings.launch')}>
        <SettingList>
          <AgentExecutableRow agent={agent} onChange={onChange} issues={issues} />
          {version.changed && <FieldHint className="row-inset my-0 py-2">{t('agentSettings.defaultsChanged')}</FieldHint>}
          <AgentSettingsOptions agent={agent} onChange={onChange} issues={issues} base={version.base} />
          {!agent.listed && <ParamRows agent={agent} onChange={onChange} issues={issues} nextId={nextId} />}
          <AgentExtraFields agent={agent} onChange={onChange} issues={issues} environmentFile={environmentFile} />
          {adapter && <p className="row-inset m-0 py-3"><a href={AGENT_ADAPTERS[adapter].referenceUrl} target="_blank" rel="noopener noreferrer"
            aria-label={t('agentSettings.reference', { adapter })} className="inline-link text-sm">{t('agentSettings.referenceLink', { adapter })}</a></p>}
        </SettingList>
      </SettingDisclosure>
      {onRemove && <div className="row-inset flex flex-wrap gap-2 py-3">
        <Button type="button" variant="outline" className="text-error" onClick={onRemove}>{t('agentSettings.remove', { name: agent.name })}</Button>
      </div>}
    </SettingList></DisclosureBody>
    {issues.filter(issue => ON_AGENT.has(issue.field)).map((issue, index) => <FieldError key={index} className="row-inset">{agentDraftIssueText(issue, t, agent)}</FieldError>)}
    {!expanded && within.length > 0 &&
      <FieldError className="row-inset pb-2"><Button type="button" variant="ref" onClick={() => setExpanded(true)}>{t('agentSettings.openErrors')}</Button></FieldError>}
  </section>;
}

/**
 * Controlled, API-free form. Its parent owns validation timing and saves the YAML after writeAgentsDraft succeeds.
 * `environmentFile` is where the server's environment file is, once its parent has read it: the form names it where a
 * variable's value has to come from.
 */
export function AgentSettings({ draft, onChange, issues = [], disabled = false, environmentFile, reportedContext, modelLists, savedAgents, refresh, root, ref }: {
  draft: AgentsDraft; onChange: (draft: AgentsDraft) => void; issues?: AgentDraftIssue[]; disabled?: boolean; environmentFile?: string;
  /** What agents have reported of their models' limits, once the parent has read the settings. */
  reportedContext?: ReportedContext; modelLists?: AgentModelLists; savedAgents?: Record<string, SavedAgent>; root?: string;
  refresh?: Parameters<typeof AgentModelSettings>[0]['refresh'];
  ref?: Ref<AgentSettingsHandle>;
}) {
  const { t } = useTranslation('panels');
  const id = useId();
  const sequence = useRef(0);
  const [duplicating, setDuplicating] = useState<AgentDraft>();
  const [removing, setRemoving] = useState<AgentDraft>();
  const [focusedCopy, setFocusedCopy] = useState<string>();
  const cards = useRef(new Map<string, AgentSettingsHandle>());
  const fieldset = useRef<HTMLFieldSetElement>(null);
  useImperativeHandle(ref, () => ({ focus() {
    const firstInvalid = draft.agents.find(agent => issues.some(issue => issue.agentId === agent.id));
    if (firstInvalid) cards.current.get(firstInvalid.id)?.focus();
    else fieldset.current?.querySelector<HTMLElement>('[data-slot="field-error"]')?.focus();
  } }), [draft.agents, issues]);
  const nextId = () => `${id}-${sequence.current++}`;
  const change = (updated: AgentsDraft) => { if (!disabled) onChange(updated); };
  const add = (agent: AgentDraft) => change({ ...draft, agents: [...draft.agents, agent] });
  const remove = (agent: AgentDraft) => change({ ...draft, agents: draft.agents.filter(was => was.id !== agent.id) });
  const detected = useAgentObservations()?.detected;
  // Detected standard profiles appear switched off until the person edits or enables them.
  const configured = new Set(draft.agents.map(agent => agent.name));
  const found = BUILTIN_ADAPTER_IDS.filter(name => {
    const observation = detected?.[name];
    return observation && (AGENT_ADAPTERS[name].command === null
      ? observation.status === 'ready'
      : observation.command !== null && observation.status !== 'not_found');
  });
  const available: AgentDraft[] = found.filter(name => !configured.has(name))
    .map(name => ({ ...newAgentDraft(name, name, `detected-${name}`), enabled: false }));
  const rows = defaultAgentOrder([...draft.agents, ...available], agent => agent.name);
  const isFound = (agent: AgentDraft) => found.some(name => name === agent.name);
  /** A deleted agent's button is gone, so the focus goes to its row where that stays, or to the row beside it. */
  const removed = useRef<string>(undefined);
  const confirmRemoval = (agent: AgentDraft) => {
    const at = rows.findIndex(row => row.id === agent.id);
    removed.current = (isFound(agent) ? agent : rows[at + 1] ?? rows[at - 1])?.name;
    remove(agent);
    setRemoving(undefined);
  };
  const focusAfterRemoval = (event: Event) => {
    const row = Array.from(fieldset.current?.querySelectorAll<HTMLElement>('[data-agent-name]') ?? []).find(each => each.dataset.agentName === removed.current);
    removed.current = undefined;
    if (!row) return;
    event.preventDefault();
    row.querySelector<HTMLElement>('button[aria-expanded]')?.focus();
  };
  const foundDuplicate = duplicating && { ...duplicating, modelLists: modelLists ?? duplicating.modelLists };
  return <AgentSettingsDisabled value={disabled}><fieldset ref={fieldset} disabled={disabled} className="min-w-0 border-0 p-0">
    <SettingSection id={`${id}-agents`} title={t('agentSettings.aiStack.agentsTitle')}
      action={<AddAgentControl names={draft.agents.map(agent => agent.name)} nextId={nextId} environmentFile={environmentFile} onAdd={add} />}>
      {rows.map(agent => <AgentSettingsCard key={agent.id} agent={{ ...agent, modelLists: modelLists ?? agent.modelLists }}
        refresh={refresh} savedAgent={savedAgents?.[agent.originalName ?? agent.name]} onEdit={() => setDuplicating(agent)} showOpened={focusedCopy === agent.id}
        ref={handle => { if (handle) cards.current.set(agent.id, handle); else cards.current.delete(agent.id); }}
        nextId={nextId} issues={issues.filter(issue => issue.agentId === agent.id)} environmentFile={environmentFile} reportedContext={reportedContext}
        onChange={updated => available.includes(agent) ? add(updated)
          : change({ ...draft, agents: draft.agents.map(was => was.id === agent.id ? updated : was) })}
        onRemove={available.includes(agent) ? undefined : () => setRemoving(agent)} />)}
    </SettingSection>
    {issues.filter(issue => !issue.agentId).map((issue, index) => <FieldError key={index} tabIndex={-1}>{agentDraftIssueText(issue, t)}</FieldError>)}
    {removing && <RemoveAgentDialog name={removing.name} found={isFound(removing)} root={root} onCancel={() => setRemoving(undefined)}
      onRemove={() => confirmRemoval(removing)} onCloseAutoFocus={focusAfterRemoval} />}
    {foundDuplicate && <DuplicateAgentDialog agent={foundDuplicate} names={[...configured]} root={root} nextId={nextId}
      onCancel={() => setDuplicating(undefined)} onAdd={agent => { add(agent); setFocusedCopy(agent.id); setDuplicating(undefined); }} />}
  </fieldset></AgentSettingsDisabled>;
}
