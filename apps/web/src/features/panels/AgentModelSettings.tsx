import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Caret, DisclosureSummary } from '@/components/ui/caret';
import { DisclosureBody } from '@/components/ui/disclosure';
import { Message } from '@/components/ui/message';
import { NativeSelect } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { Tag } from '@/components/ui/tag';
import { USE_NEW_MODELS, type ListedModel } from '@alpacawork/contract';
import type { AgentChoice } from '@alpacawork/contract/agent-selection';
import { agentOffer, type AgentDraft } from './agent-settings-draft';
import { catalogForAgent, changeModel, isNewModel, snapshotModels, withoutExcludedValues } from './agent-model-draft';

const unset = '-';
const displayName = (model: ListedModel) => model.aliases.length ? model.id : model.name;

type Refresh = { busy: boolean; failed: boolean; refresh: () => void };

function ModelOption({ row, full, update, id }: {
  row: AgentChoice; full: AgentChoice; update: (value: string | null, toggle?: boolean) => void; id: string;
}) {
  const { t } = useTranslation('panels');
  const keyName = row.key === 'fast' ? t('agentModels.speed') : row.key;
  const noChoices = row.candidates.length < 2;
  const reasons = noChoices ? t('agentModels.singleChoice') : undefined;
  return <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 py-1 narrow:grid-cols-[minmax(0,1fr)_auto]">
    <span id={id} className="text-sm text-muted">{keyName}</span>
    <div role="group" aria-labelledby={id} className="flex min-w-0 flex-wrap gap-1 narrow:col-span-full narrow:row-start-2">
      {full.candidates.filter(value => value !== null).map(value => {
        const active = row.candidates.includes(value);
        const locked = active && row.candidates.length === 1;
        return <Button key={value} type="button" variant="outline" aria-pressed={active}
          aria-disabled={locked || undefined} title={locked ? t('agentModels.keepChoice') : undefined}
          className="aria-pressed:border-lit-line aria-pressed:bg-press aria-pressed:font-semibold"
          onClick={() => { if (!locked) update(value, true); }}>{value}</Button>;
      })}
    </div>
    <label className="flex items-center justify-end gap-2 text-sm text-muted narrow:col-start-2 narrow:row-start-1">
      {t('agentModels.initial')}
      <NativeSelect aria-label={t('agentModels.initialOption', { option: keyName })} className="min-w-24"
        value={row.initial ?? unset} disabled={noChoices} aria-describedby={reasons ? `${id}-reason` : undefined}
        onChange={event => update(event.target.value === unset ? null : event.target.value)}>
        {row.candidates.map(value => <option key={value ?? unset} value={value ?? unset}>
          {value ?? t(row.key === 'fast' ? 'agentModels.normal' : 'agentModels.automatic')}
        </option>)}
      </NativeSelect>
    </label>
    {reasons && <span id={`${id}-reason`} className="col-span-full text-sm text-muted">{reasons}</span>}
  </div>;
}

function ModelRow({ agent, model, choices, listed, enabled, fresh, onChange }: {
  agent: AgentDraft; model: ListedModel; choices: AgentChoice[];
  listed: boolean; enabled: boolean; fresh: boolean; onChange: (agent: AgentDraft) => void;
}) {
  const { t } = useTranslation('panels');
  const [open, setOpen] = useState(false);
  const id = useId();
  const full = enabled && choices.length ? withoutExcludedValues(agent, model.id)?.models[model.id] ?? choices : [];
  const summary = choices.flatMap(row => row.initial !== null ? [row.initial]
    : row.key === 'effort' ? [t('agentModels.automatic')] : []);
  const name = <span className="min-w-0 leading-tight [overflow-wrap:anywhere]">
    <span className="font-semibold">{displayName(model)}</span>
    {model.aliases[0] && <span className="block text-sm font-normal text-muted">{model.aliases[0]}</span>}
  </span>;
  const patch = (change: NonNullable<AgentDraft['models']>[string]) => onChange(changeModel(agent, model.id, change));
  return <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 border-b border-line last:border-b-0" data-model={model.id}>
    {listed && <label className="flex min-h-12 cursor-pointer items-center ps-3" title={t('agentModels.use', { model: displayName(model) })}>
      <Switch checked={enabled} aria-label={t('agentModels.use', { model: displayName(model) })}
        onCheckedChange={use => { setOpen(false); patch({ use }); }} />
    </label>}
    {enabled && choices.length > 0 ? <details open={open} onToggle={event => setOpen(event.currentTarget.open)} className={listed ? 'min-w-0' : 'col-span-full min-w-0'}>
      <DisclosureSummary aria-controls={`${id}-options`} className="min-h-12 gap-2 py-2 pe-3 narrow:min-h-12 focus-visible:ring-1 focus-visible:ring-inset">
        <Caret open={open} className="ms-1" />{name}
        {fresh && <Tag>{t('agentModels.new')}</Tag>}
        <span className="ms-auto text-end text-sm font-semibold" hidden={open}>{summary.join(' · ')}</span>
      </DisclosureSummary>
    </details> : <div className="flex min-h-12 min-w-0 items-center gap-2 py-2 pe-3">{name}{fresh && <Tag>{t('agentModels.new')}</Tag>}</div>}
    {enabled && choices.length > 0 && <DisclosureBody open={open} className="col-span-full min-w-0">
      <div id={`${id}-options`} className="grid gap-y-2 px-3 pb-3">
        {choices.map(row => {
          const original = full.find(choice => choice.key === row.key);
          return original && <ModelOption key={row.key} id={`${id}-${row.key}`} row={row} full={original}
            update={(value, toggle) => {
              if (!toggle || value === null) { patch({ [row.key]: value }); return; }
              const current = agent.models?.[model.id]?.off ?? [];
              patch({ off: current.includes(value) ? current.filter(item => item !== value) : [...current, value] });
            }} />;
        })}
      </div>
    </DisclosureBody>}
  </div>;
}

export function AgentModelSettings({ agent, onChange, refresh, onEdit, focusId, savedModels }: {
  agent: AgentDraft; onChange: (agent: AgentDraft) => void; refresh?: Refresh; onEdit: () => void; focusId?: string; savedModels?: AgentDraft['models'];
}) {
  const { t, i18n } = useTranslation('panels');
  const id = useId();
  const [showUnused, setShowUnused] = useState(false);
  const catalog = catalogForAgent(agent);
  const offer = agentOffer(agent);
  if (!offer?.model && !catalog) return null;
  const listed = !!catalog;
  const available = offer?.model?.candidates ?? [];
  const models: ListedModel[] = catalog?.list.models ?? available.flatMap(value => value === null ? [] : [{ id: value, name: value, aliases: [], options: {} }]);
  const fresh = (model: string) => listed && isNewModel({ ...agent, models: savedModels }, model);
  const visible = models.filter(model => available.includes(model.id) || fresh(model.id));
  const unused = listed ? models.filter(model => !visible.includes(model)) : [];
  const removed = agent.initialModel && agent.initialModel !== unset && catalog && !models.some(model => model.id === agent.initialModel);
  const canDuplicate = available.some(value => value !== null);
  const acquired = catalog && catalog.sources.every(source => catalog.list.sources[source] === 'ok');
  const failed = refresh?.failed || catalog && Object.keys(catalog.list.sources).length > 0 && !acquired;
  const fetchedAt = catalog?.list.fetchedAt;
  const date = fetchedAt ? new Intl.DateTimeFormat(i18n.language, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(fetchedAt)) : null;
  const state = refresh?.busy ? t('agentModels.refreshing') : failed ? date ? t('agentModels.stale', { date }) : t('agentModels.unavailable')
    : date && catalog ? t('agentModels.updated', { source: catalog.sources.includes('cli') ? t('agentModels.cli') : 'models.dev', date }) : t('agentModels.bundled');

  const render = (model: ListedModel) => <ModelRow key={model.id} model={model} agent={agent}
    choices={(offer?.models[model.id] ?? []).filter(choice => choice.active && choice.candidates.length > 0)}
    listed={listed} enabled={available.includes(model.id) || isNewModel(agent, model.id) && USE_NEW_MODELS}
    fresh={fresh(model.id)} onChange={onChange} />;
  const hasRows = listed || visible.some(model => offer?.models[model.id]?.some(choice => choice.active && choice.candidates.some(value => value !== null)));

  return <section aria-labelledby={`${id}-heading`} className="min-w-0 space-y-2 border-t border-line pt-4">
    {listed && <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <h4 id={`${id}-heading`} className="font-semibold">{t('agentSettings.choices')}</h4>
      <div className="flex flex-wrap items-center gap-2">
        <span role="status" className={failed ? 'text-sm text-warn' : 'text-sm text-muted'}>{state}</span>
        {refresh && <Button type="button" variant="quiet" disabled={refresh.busy} onClick={refresh.refresh}>
          {t(failed ? 'agentModels.retry' : 'agentModels.refresh')}
        </Button>}
        <Button type="button" variant="outline" disabled={!canDuplicate}
          aria-describedby={!canDuplicate ? `${id}-no-choices` : undefined} onClick={onEdit}>{t('agentModels.edit')}</Button>
      </div>
    </div>}
    {!listed && <span id={`${id}-heading`} className="sr-only">{t('agentModels.initialModel')}</span>}
    <label className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2 text-sm text-muted">
      {t('agentModels.initialModel')}
      <NativeSelect id={focusId} className="min-w-0" value={offer?.model?.initial ?? unset} disabled={!available.length}
        aria-describedby={!available.length ? `${id}-no-choices` : undefined}
        onChange={event => onChange({ ...agent, initialModel: event.target.value, ...(catalog && !agent.models && { models: snapshotModels(agent, catalog.list) }) })}>
        {!available.length && <option value={unset}>{t('agentModels.noModels')}</option>}
        {available.map(model => <option key={model ?? unset} value={model ?? unset}>{model ?? t('agentModels.automatic')}</option>)}
      </NativeSelect>
    </label>
    {!available.length && <Message tone="caution" size="line" title={<span id={`${id}-no-choices`}>{t('agentModels.enableModel')}</span>} />}
    {removed && <Message tone="caution" size="line" title={offer?.model?.initial
      ? t('agentModels.removedFallback', { old: agent.initialModel, model: offer.model.initial })
      : t('agentModels.removed', { old: agent.initialModel })} />}
    {hasRows && <div className="overflow-hidden rounded-md border border-line">
      {visible.map(render)}
      {!!unused.length && <>
        <details open={showUnused} onToggle={event => setShowUnused(event.currentTarget.open)}>
          <DisclosureSummary className="min-h-control-sm gap-2 bg-lit px-3 py-1 text-sm text-muted narrow:min-h-control-sm">
            <Caret open={showUnused} />{t('agentModels.unused', { count: unused.length })}
          </DisclosureSummary>
        </details>
        <DisclosureBody open={showUnused}>{unused.map(render)}</DisclosureBody>
      </>}
    </div>}
  </section>;
}
