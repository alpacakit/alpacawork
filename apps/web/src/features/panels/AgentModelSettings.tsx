import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { DisclosureSummary } from '@/components/ui/caret';
import { DisclosureBody, TreeDisclosureChevron } from '@/components/ui/disclosure';
import { Message } from '@/components/ui/message';
import { NativeSelect } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { StatusDot } from '@/components/ui/status-dot';
import { Tag } from '@/components/ui/tag';
import type { AgentChoice } from '@alpacawork/contract/agent-selection';
import { useChoiceText } from '@/features/forms/choice-text';
import { agentOffer, type AgentDraft } from './agent-settings-draft';
import { catalogForAgent, changeModel, isNewModel, withoutExcludedValues } from './agent-model-draft';

const unset = '-';
const rowDivider = 'border-t border-line first:border-t-0';
const modelRow = 'flex min-h-12 min-w-0 items-center gap-2 py-2 ps-1 pe-3 narrow:min-h-12';

type Refresh = { busy: boolean; failed: boolean; refresh: () => void };

function ModelOption({ row, full, update, id }: {
  row: AgentChoice; full: AgentChoice; update: (value: string | null, toggle?: boolean) => void; id: string;
}) {
  const { t } = useTranslation('panels');
  const text = useChoiceText();
  const keyName = text.row(row.key);
  const noChoices = row.candidates.length < 2;
  const reasons = row.candidates.length === 1 ? t('agentModels.singleChoice') : undefined;
  return <div className="col-span-full grid min-w-0 grid-cols-subgrid items-center gap-y-2 py-1">
    <span id={id} className="min-w-12.5 text-sm text-muted">{keyName}</span>
    <div role="group" aria-labelledby={id} className="flex w-fit min-w-0 flex-wrap gap-0.5 rounded-(--app-radius-md) border border-line bg-(--inbox-ground) p-0.5 narrow:col-span-full narrow:w-max narrow:max-w-full narrow:row-start-2">
      {full.candidates.filter(value => value !== null).map(value => {
        const active = row.candidates.includes(value);
        const locked = active && row.candidates.length === 1;
        return <Button key={value} type="button" variant="ghost" aria-pressed={active}
          aria-disabled={locked || undefined} title={locked ? t('agentModels.keepChoice') : undefined}
          className="border border-transparent !px-2.25 text-soft font-medium aria-pressed:border-lit-line aria-pressed:bg-raised aria-pressed:font-semibold aria-pressed:text-ink aria-pressed:hover:bg-raised !rounded-(--app-radius-sm) narrow:!px-1.5"
          onClick={() => { if (!locked) update(value, true); }}>{value}</Button>;
      })}
    </div>
    <label className="contents">
      <span className="text-sm text-muted narrow:col-start-2 narrow:row-start-1">{t('agentModels.initial')}</span>
      <NativeSelect id={`${id}-initial`} aria-label={t('agentModels.initialOption', { option: keyName })} className="min-w-24 narrow:col-start-3 narrow:row-start-1"
        value={row.initial ?? unset} disabled={noChoices} aria-describedby={reasons ? `${id}-reason` : undefined}
        onChange={event => update(event.target.value === unset ? null : event.target.value)}>
        {row.candidates.map(value => <option key={value ?? unset} value={value ?? unset}>
          {value ?? t('agentModels.automatic')}
        </option>)}
      </NativeSelect>
    </label>
    {reasons && <span id={`${id}-reason`} className="col-span-full text-sm text-muted">{reasons}</span>}
  </div>;
}

function ModelRow({ agent, model, aliases, choices, listed, enabled, fresh, onChange }: {
  agent: AgentDraft; model: string; aliases?: readonly string[]; choices: AgentChoice[];
  listed: boolean; enabled: boolean; fresh: boolean; onChange: (agent: AgentDraft) => void;
}) {
  const { t } = useTranslation('panels');
  const [open, setOpen] = useState(false);
  const id = useId();
  const expandable = enabled && choices.length > 0;
  const full = expandable ? withoutExcludedValues(agent, model)?.models[model] ?? choices : [];
  const summary = choices.flatMap(row => row.initial !== null ? [row.initial]
    : row.key === 'effort' ? [t('agentModels.automatic')] : []);
  const patch = (change: NonNullable<AgentDraft['models']>[string]) => onChange(changeModel(agent, model, change));
  const rowFace = <>
    <span className="grid w-2.5 flex-none place-items-center text-muted">{expandable && <TreeDisclosureChevron open={open} />}</span>
    <span className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
      <span className="font-semibold">{model}</span>
      {aliases?.map(alias => <span key={alias} className="min-w-0 font-mono text-xs text-muted">{alias}</span>)}
    </span>
    {fresh && <Tag>{t('agentModels.new')}</Tag>}
  </>;
  return <div className={`grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 ${rowDivider}`} data-model={model}>
    {listed && <label className="flex min-h-12 cursor-pointer items-center ps-3" title={t('agentModels.use', { model })}>
      <Switch checked={enabled} aria-label={t('agentModels.use', { model })}
        onCheckedChange={use => { setOpen(false); patch({ use }); }} />
    </label>}
    {expandable ? <details open={open} onToggle={event => setOpen(event.currentTarget.open)} className={listed ? 'min-w-0' : 'col-span-full min-w-0'}>
      <DisclosureSummary aria-controls={`${id}-options`} className={`${modelRow} rounded-sm hover:bg-hover focus-visible:ring-1 focus-visible:ring-inset`}>
        {rowFace}
        <span className="ms-auto text-end text-sm font-semibold" hidden={open}>{summary.join(' · ')}</span>
      </DisclosureSummary>
    </details> : <div className={listed ? modelRow : `col-span-full ${modelRow}`}>{rowFace}</div>}
    {expandable && <DisclosureBody open={open} className="col-span-full min-w-0">
      <div id={`${id}-options`} className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] gap-x-2.5 gap-y-2 ps-16 pe-3 pb-3 narrow:grid-cols-[minmax(0,1fr)_auto_auto] narrow:gap-x-2.5 narrow:px-1.5">
        {choices.map(row => {
          const original = full.find(choice => choice.key === row.key);
          return original && <ModelOption key={row.key} id={`${id}-${row.key}`} row={row} full={original}
            update={(value, toggle) => {
              if (!toggle || value === null) { patch({ [row.key]: value }); return; }
              const current = agent.models?.[model]?.off ?? [];
              patch({ off: current.includes(value) ? current.filter(item => item !== value) : [...current, value] });
            }} />;
        })}
      </div>
    </DisclosureBody>}
  </div>;
}

export function AgentModelSettings({ agent, onChange, refresh, onEdit, focusId, savedAgent }: {
  agent: AgentDraft; onChange: (agent: AgentDraft) => void; refresh?: Refresh; onEdit: () => void; focusId?: string; savedAgent?: Pick<AgentDraft, 'command' | 'models'>;
}) {
  const { t, i18n } = useTranslation('panels');
  const id = useId();
  const [showUnused, setShowUnused] = useState(false);
  const catalog = catalogForAgent(agent);
  const offer = agentOffer(agent);
  if (!offer?.model && !catalog) return null;
  const listed = !!catalog;
  const available = offer?.model?.candidates ?? [];
  const configured = offer?.models ?? {};
  const models = catalog?.list.models.map(model => model.id) ?? Object.keys(configured).filter(model => model !== unset);
  const fresh = (model: string) => listed && isNewModel({ ...agent, models: savedAgent?.models }, model);
  const enabled = (model: string) => Object.hasOwn(configured, model);
  const freshCount = models.filter(fresh).length;
  const visible = models.filter(model => enabled(model) || fresh(model));
  const unused = listed ? models.filter(model => !visible.includes(model)) : [];
  const removed = agent.initialModel && agent.initialModel !== unset && catalog && !models.includes(agent.initialModel);
  const canDuplicate = available.some(value => value !== null);
  const status = catalog?.list.status;
  const failed = refresh?.failed || status === 'unavailable' || status === 'signed_out';
  const fetchedAt = catalog?.list.fetchedAt;
  const date = fetchedAt ? new Intl.DateTimeFormat(i18n.language, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(fetchedAt)) : null;
  const source = savedAgent?.command?.split(/[/\\]/).at(-1) ?? catalog?.command;
  const state = refresh?.busy ? t('agentModels.refreshing') : failed ? date ? t('agentModels.stale', { date }) : t('agentModels.unavailable')
    : date && source ? <><StatusDot /><span>{source}</span><time dateTime={fetchedAt ?? undefined}>{date}</time></> : t('agentModels.bundled');

  const render = (model: string) => <ModelRow key={model} model={model} agent={agent}
    aliases={catalog?.list.models.find(entry => entry.id === model)?.aliases}
    choices={(configured[model] ?? []).filter(choice => choice.active)}
    listed={listed} enabled={enabled(model)}
    fresh={fresh(model)} onChange={onChange} />;
  const hasRows = listed || visible.some(model => configured[model]?.some(choice =>
    choice.active && (choice.required || choice.candidates.some(value => value !== null))));

  return <section aria-labelledby={`${id}-heading`} className="min-w-0 space-y-2 border-t border-line pt-4">
    {listed && <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <h4 id={`${id}-heading`} className="font-semibold">{t('agentSettings.choices')}</h4>
      <div className="flex flex-wrap items-center gap-2">
        <span role="status" className={failed ? 'text-sm text-warn' : 'inline-flex items-center gap-1.5 text-sm text-muted'}>{state}</span>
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
      <NativeSelect id={focusId ?? `${id}-initial`} className="min-w-0 justify-self-start" value={offer?.model?.initial ?? unset} disabled={!available.length}
        aria-describedby={!available.length ? `${id}-no-choices` : undefined}
        onChange={event => onChange({ ...agent, initialModel: event.target.value })}>
        {!available.length && <option value={unset}>{t('agentModels.noModels')}</option>}
        {available.map(model => <option key={model ?? unset} value={model ?? unset}>{model ?? t('agentModels.automatic')}</option>)}
      </NativeSelect>
    </label>
    {!available.length && <Message tone="caution" size="line" title={<span id={`${id}-no-choices`}>{t('agentModels.enableModel')}</span>} />}
    {removed && <Message tone="caution" size="line" title={offer?.model?.initial
      ? t('agentModels.removedFallback', { old: agent.initialModel, model: offer.model.initial })
      : t('agentModels.removed', { old: agent.initialModel })} />}
    {freshCount > 0 && <p className="text-sm text-muted">{t('agentModels.newEnabled', { count: freshCount })}</p>}
    {hasRows && <div data-fold-surface className="isolate rounded-md border border-line">
      {visible.map(render)}
      {!!unused.length && <div className={`relative ${rowDivider}`}>
        <details className="peer/unused" open={showUnused} onToggle={event => setShowUnused(event.currentTarget.open)}>
          <DisclosureSummary className="min-h-control-sm gap-2 rounded-b-md px-3 py-1 text-sm text-muted narrow:min-h-control-sm">
            <TreeDisclosureChevron open={showUnused} />{t('agentModels.unused', { count: unused.length })}
          </DisclosureSummary>
        </details>
        <DisclosureBody open={showUnused}>{unused.map(render)}</DisclosureBody>
        {/* The summary's hover ground, on the card's lining so it takes the card's corners throughout a fold. */}
        <div data-surface-lining aria-hidden="true" className="pointer-events-none absolute inset-0 -z-1 overflow-hidden rounded-b-[calc(var(--radius-md)-1px)] peer-hover/unused:*:bg-hover">
          <div className="h-control-sm" />
        </div>
      </div>}
    </div>}
  </section>;
}
