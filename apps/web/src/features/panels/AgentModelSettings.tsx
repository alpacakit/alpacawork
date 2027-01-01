import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeading } from '@/components/ui/dialog';
import { DisclosureBody } from '@/components/ui/disclosure';
import { SettingOpenRow } from '@/components/settings/SettingOpenRow';
import { Message } from '@/components/ui/message';
import { NativeSelect } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { StatusDot } from '@/components/ui/status-dot';
import { Tag } from '@/components/ui/tag';
import { modelEffortLevels } from '@alpacawork/contract';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { SETTING_FIELD } from '@/components/settings/SettingControl';
import { SettingDisclosure } from '@/components/settings/SettingDisclosure';
import { SettingList } from '@/components/settings/SettingList';
import { SettingRow } from '@/components/settings/SettingRow';
import { useAgentSettingsDisabled } from './agent-settings-editing';
import { agentDraftIssueText } from './agent-settings-issues';
import { AgentContextRow, contextModelKeys, type ReportedContext } from './AgentSettingsContext';
import type { WrittenAgentSetting } from '@alpacawork/contract/agent-settings';
import type { AgentChoice } from '@alpacawork/contract/agent-selection';
import { useOpenOnIssue } from './use-open-on-issue';
import { AGENT_ADAPTERS } from '@alpacawork/contract/agent-adapters';
import { useChoiceText } from '@/features/forms/choice-text';
import { draftAdapter, editModelList, followModelList, readableOffer, isOptionalDraftParam, modelNames, modelParam, unusedParamReason, type AgentDraft, type AgentDraftIssue } from './agent-settings-draft';
import { catalogForAgent, changeModel, isNewModel, withoutExcludedValues } from './agent-model-draft';

const unset = '-';

/** The agent as last saved: with a list of its own (`params`), its models say nothing of what is new on the followed one. */
export type SavedAgent = Pick<WrittenAgentSetting, 'command' | 'models' | 'params'>;
type Refresh = { busy: boolean; failed: boolean; refresh: () => void };

const inOrder = (values: readonly string[]) => values.every(value => (modelEffortLevels as readonly string[]).includes(value))
  ? modelEffortLevels.filter(level => values.includes(level)) : values;

/** What one choice of a model may take, and which of it is taken first. A choice whose one value is on asks nothing, so it is not shown. */
function ModelOption({ row, full, update, id }: {
  row: AgentChoice; full: AgentChoice; update: (value: string | null, toggle?: boolean) => void; id: string;
}) {
  const { t } = useTranslation('panels');
  const keyName = useChoiceText().row(row.key);
  const offered = full.candidates.filter(value => value !== null);
  return <>
    {offered.some(value => offered.length > 1 || !row.candidates.includes(value)) && <SettingRow id={id} group layout="drop" label={t('agentModels.offered', { option: keyName })}>
      <div role="group" aria-labelledby={`${id}-label`} className="flex flex-wrap gap-x-4 @min-[32rem]/setting-list:justify-end">
        {inOrder(offered).map(value => {
          const active = row.candidates.includes(value), last = active && row.candidates.length === 1;
          return <label key={value} title={last ? t('agentModels.keepChoice') : undefined} className="flex min-h-(--control) cursor-pointer items-center gap-2 has-disabled:cursor-default">
            <input type="checkbox" className="size-4 flex-none accent-ink" checked={active} disabled={last} onChange={() => update(value, true)} />{value}
          </label>;
        })}
      </div>
    </SettingRow>}
    {row.candidates.length > 1 && <SettingRow id={`${id}-initial`} layout="drop" label={t('agentModels.initialOption', { option: keyName })}>
      <NativeSelect id={`${id}-initial`} variant="field" className={SETTING_FIELD}
        value={row.initial ?? unset} onChange={event => update(event.target.value === unset ? null : event.target.value)}>
        {[...row.candidates.filter(value => value === null), ...inOrder(row.candidates.filter(value => value !== null))].map(value => <option key={value ?? unset} value={value ?? unset}>
          {value ?? t('agentModels.automatic')}
        </option>)}
      </NativeSelect>
    </SettingRow>}
  </>;
}

const limitRefused = (issues: AgentDraftIssue[], model: string) => issues.some(issue => issue.field === 'context' && issue.path?.includes(model));

/** The rest of the list stays where it is, so the focus passes to a neighbour before the row goes. */
function focusNeighbour(row: Element | null) {
  const next = row?.nextElementSibling, neighbour = next?.matches('[data-model]') ? next : row?.previousElementSibling;
  neighbour?.querySelector<HTMLElement>('button[aria-expanded], select')?.focus();
}

function ModelRow({ agent, model, aliases, choices, listed, enabled, fresh, onChange, onRemove, issues, reported }: {
  agent: AgentDraft; model: string; aliases?: readonly string[]; choices: AgentChoice[];
  listed: boolean; enabled: boolean; fresh: boolean; onChange: (agent: AgentDraft) => void; onRemove?: () => void;
  issues: AgentDraftIssue[]; reported: ReportedContext | undefined;
}) {
  const { t } = useTranslation('panels');
  // A refused limit stands inside.
  const [open, setOpen] = useOpenOnIssue(limitRefused(issues, model));
  const id = useId();
  // `-` is how the settings write that no model is named.
  const name = model === unset ? t('agentModels.automatic') : model;
  const full = enabled ? withoutExcludedValues(agent, model)?.models[model] ?? choices : [];
  const summary = choices.flatMap(row => row.initial !== null ? [row.initial] : []);
  const patch = (change: NonNullable<AgentDraft['models']>[string]) => onChange(changeModel(agent, model, change));
  return <div className="min-w-0" data-model={model}>
    <SettingOpenRow summary={summary.join(' · ') || undefined}
      control={listed ? <Switch checked={enabled} aria-label={t('agentModels.use', { model: name })} title={t('agentModels.use', { model: name })}
        onCheckedChange={use => { if (!use) setOpen(false); patch({ use }); }} />
        : onRemove && <Button type="button" variant="quiet" size="icon" aria-label={t('agentModels.removeModel', { model: name })} title={t('agentModels.removeModel', { model: name })}
          onClick={event => { focusNeighbour(event.currentTarget.closest('[data-model]')); onRemove(); }}><Icon name="close" className="size-4" /></Button>}
      toggle={{ open, onToggle: () => setOpen(!open), controls: `${id}-options`,
        label: t(open ? 'agentSettings.collapse' : 'agentSettings.expand', { name }) }}>
      <span className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
        <span>{name}</span>
        {aliases?.map(alias => <span key={alias} className="mt-type-close min-w-0 font-mono text-xs text-muted">{alias}</span>)}
      </span>
      {fresh && <Tag>{t('agentModels.new')}</Tag>}
    </SettingOpenRow>
    <DisclosureBody open={open} className="min-w-0">
      <SettingList id={`${id}-options`} className="ms-6 pb-2">
        {choices.map(row => {
          const original = full.find(choice => choice.key === row.key);
          return original && <ModelOption key={row.key} id={`${id}-${row.key}`} row={row} full={original}
            update={(value, toggle) => {
              if (!toggle || value === null) { patch({ [row.key]: value }); return; }
              const current = agent.models?.[model]?.off ?? [];
              patch({ off: current.includes(value) ? current.filter(item => item !== value) : [...current, value] });
            }} />;
        })}
        <AgentContextRow agent={agent} model={model} onChange={onChange} issues={issues} reported={reported} />
      </SettingList>
    </DisclosureBody>
  </div>;
}

/** Adds a model by its name to a list kept by hand. */
function AddModel({ taken, error, onAdd }: { taken: string[]; error?: string; onAdd: (models: string[]) => void }) {
  const { t } = useTranslation('panels');
  const [name, setName] = useState('');
  const id = useId(), typed = [...new Set(modelNames(name))], fresh = typed.filter(model => !taken.includes(model));
  const known = typed.length > 0 && !fresh.length;
  const add = () => { if (fresh.length) { onAdd(fresh); setName(''); } };
  return <SettingRow id={id} layout="field" label={t('agentModels.addModel')} error={known ? t('agentModels.alreadyListed') : error}>
    <div className="flex gap-2">
      <Input id={id} className="min-w-0 flex-1" value={name} placeholder={t('agentModels.modelName')} spellCheck={false} autoCapitalize="off"
        onChange={event => setName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); add(); } }} />
      <Button type="button" variant="outline" disabled={!fresh.length} onClick={add}>{t('agentSettings.add')}</Button>
    </div>
  </SettingRow>;
}

export function AgentModelSettings({ agent, onChange, refresh, onEdit, focusId, savedAgent, issues, reported }: {
  issues: AgentDraftIssue[]; reported: ReportedContext | undefined;
  agent: AgentDraft; onChange: (agent: AgentDraft) => void; refresh?: Refresh; onEdit: () => void; focusId?: string; savedAgent?: SavedAgent;
}) {
  const { t, i18n } = useTranslation('panels');
  const id = useId();
  const disabled = useAgentSettingsDisabled();
  const [confirmFollow, setConfirmFollow] = useState(false);
  const followButton = useRef<HTMLButtonElement>(null);
  const initialId = focusId ?? `${id}-initial`;
  const catalog = catalogForAgent(agent);
  const adapter = draftAdapter(agent);
  const offer = readableOffer(agent);
  const listed = !!catalog, manual = modelParam(agent), written = modelNames(manual?.values ?? '');
  const unusedReason = listed ? null : unusedParamReason(agent, 'model');
  const available = offer?.model?.candidates ?? (listed ? [] : written.map(value => value === unset ? null : value));
  const configured = offer?.models ?? {};
  const models = catalog?.list.models.map(model => model.id) ?? written;
  const fresh = (model: string) => listed && savedAgent?.params === undefined && isNewModel({ ...agent, models: savedAgent?.models }, model);
  const enabled = (model: string) => !listed || Object.hasOwn(configured, model);
  const freshCount = models.filter(fresh).length;
  const visible = models.filter(model => enabled(model) || fresh(model));
  const off = listed ? models.filter(model => !visible.includes(model)) : [];
  const [offOpen, setOffOpen] = useOpenOnIssue(off.some(model => limitRefused(issues, model)));
  const removed = agent.initialModel && agent.initialModel !== unset && catalog && !models.includes(agent.initialModel);
  const canDuplicate = available.some(value => value !== null);
  const status = catalog?.list.status;
  const failed = refresh?.failed || status === 'unavailable' || status === 'signed_out';
  const fetchedAt = catalog?.list.fetchedAt;
  const date = fetchedAt ? new Intl.DateTimeFormat(i18n.language, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(fetchedAt)) : null;
  const source = savedAgent?.command?.split(/[/\\]/).at(-1) ?? catalog?.command;
  const state = refresh?.busy ? t('agentModels.refreshing') : failed ? date ? t('agentModels.stale', { date }) : t('agentModels.unavailable')
    : date && source ? <><StatusDot /><span>{source}</span><time dateTime={fetchedAt ?? undefined}>{date}</time></> : t('agentModels.bundled');

  const listErrors = issues.filter(issue => manual && issue.rowId === manual.id).map(issue => agentDraftIssueText(issue, t, agent));
  const render = (model: string) => <ModelRow key={model} model={model} agent={agent}
    aliases={catalog?.list.models.find(entry => entry.id === model)?.aliases}
    choices={(configured[model] ?? []).filter(choice => choice.active)}
    listed={listed} enabled={enabled(model)} issues={issues} reported={reported}
    onRemove={!listed && (written.length > 1 || isOptionalDraftParam(agent, 'model')) ? () => onChange(editModelList(agent, written.filter(value => value !== model))) : undefined}
    fresh={fresh(model)} onChange={onChange} />;
  const followable = !listed && !!adapter && !!AGENT_ADAPTERS[adapter].modelDiscovery;
  const limits = contextModelKeys(agent).filter(model => !models.includes(model)).map(model =>
    <AgentContextRow key={model} named agent={agent} model={model} onChange={onChange} issues={issues} reported={reported} />);
  // An agent that is never passed a model has no list to keep, only the limit of its conversations.
  if (!manual && unusedReason) return limits;
  const followed = followModelList(agent);
  return <>
    <SettingRow id={`${id}-models`} group layout="action" label={t('agentModels.title')} hint={listed
      ? <span role="status" className={failed ? 'text-warn' : 'flex flex-wrap items-center gap-x-1.5'}>{state}</span>
      : unusedReason ? t(unusedReason === 'adapter' ? 'agentSettings.unusedAdapter' : 'agentSettings.unusedOptions')
      : followable && t('agentModels.manualHint')}>
      <div className="flex flex-wrap items-center gap-2">
        {listed && refresh && <Button type="button" variant="outline" disabled={refresh.busy} onClick={refresh.refresh}>
          {t(failed ? 'agentModels.retry' : 'agentModels.refresh')}
        </Button>}
        {listed && <Button type="button" variant="outline" disabled={!canDuplicate} onClick={onEdit}>{t('agentModels.duplicate')}</Button>}
        {followable && <Button ref={followButton} type="button" variant="outline" onClick={() => setConfirmFollow(true)}>{t('agentModels.follow')}</Button>}
      </div>
      <Dialog open={confirmFollow} onOpenChange={setConfirmFollow}>
        {/* Drawn only while open: it gives the focus back to what had it when it was first drawn. Going back takes that
            button away, and the next setting takes the focus. */}
        {confirmFollow && <DialogContent onCloseAutoFocus={event => {
          if (followButton.current) return;
          event.preventDefault();
          document.getElementById(initialId)?.focus({ preventScroll: true });
        }}><DialogHeading title={t('agentModels.followTitle', { name: agent.name })}
            description={<>{t('agentModels.followNote')}{agent.options && !followed.options && <span className="mt-type-close block">{t('agentModels.followOptions')}</span>}</>} />
          <DialogBody><DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmFollow(false)}>{t('agentSettings.cancel')}</Button>
            <Button type="button" disabled={disabled} onClick={() => { onChange(followed); setConfirmFollow(false); }}>{t('agentModels.follow')}</Button>
          </DialogFooter></DialogBody>
        </DialogContent>}
      </Dialog>
    </SettingRow>
    <SettingRow id={initialId} layout="field" label={t('agentModels.initialModel')}>
      <NativeSelect id={initialId} variant="field" className="w-full" value={offer?.model?.initial ?? unset} disabled={!available.length}
        aria-describedby={!available.length ? `${id}-no-choices` : undefined}
        onChange={event => onChange({ ...agent, initialModel: event.target.value })}>
        {!available.length && <option value={unset}>{t(listed ? 'agentModels.noModels' : 'agentModels.automatic')}</option>}
        {available.map(model => <option key={model ?? unset} value={model ?? unset}>{model ?? t('agentModels.automatic')}</option>)}
      </NativeSelect>
    </SettingRow>
    {((listed && !available.length) || removed || freshCount > 0) && <div className="row-inset space-y-2 py-2">
      {listed && !available.length && <Message tone="caution" size="line" title={<span id={`${id}-no-choices`}>{t('agentModels.enableModel')}</span>} />}
      {removed && <Message tone="caution" size="line" title={offer?.model?.initial
        ? t('agentModels.removedFallback', { old: agent.initialModel, model: offer.model.initial })
        : t('agentModels.removed', { old: agent.initialModel })} />}
      {freshCount > 0 && <p className="text-sm text-muted">{t('agentModels.newEnabled', { count: freshCount })}</p>}
    </div>}
    {visible.map(render)}
    {!!off.length && <SettingDisclosure open={offOpen} onOpenChange={setOffOpen} summary={t('agentModels.unused')} count={off.length}>
      <SettingList>{off.map(render)}</SettingList>
    </SettingDisclosure>}
    {!listed && <AddModel taken={written} error={listErrors.join('\n') || undefined} onAdd={added => onChange(editModelList(agent, [...written, ...added]))} />}
    {limits}
  </>;
}
