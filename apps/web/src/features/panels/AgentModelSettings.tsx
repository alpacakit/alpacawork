import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { DisclosureSummary } from '@/components/ui/caret';
import { DisclosureBody, DisclosureChevron } from '@/components/ui/disclosure';
import { SettingOpenRow } from '@/components/settings/SettingOpenRow';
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
    <div role="group" aria-labelledby={id} className="flex w-fit min-w-0 flex-wrap gap-0.5 rounded-(--app-radius-md) border border-line bg-(--inbox-ground) p-0.5 @max-[32rem]/setting-list:col-span-full @max-[32rem]/setting-list:w-max @max-[32rem]/setting-list:max-w-full @max-[32rem]/setting-list:row-start-2">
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
      <span className="text-sm text-muted @max-[32rem]/setting-list:col-start-2 @max-[32rem]/setting-list:row-start-1">{t('agentModels.initial')}</span>
      <NativeSelect id={`${id}-initial`} aria-label={t('agentModels.initialOption', { option: keyName })} className="min-w-24 @max-[32rem]/setting-list:col-start-3 @max-[32rem]/setting-list:row-start-1"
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
  return <div className="min-w-0" data-model={model}>
    <SettingOpenRow summary={summary.join(' · ') || undefined}
      control={listed && <Switch checked={enabled} aria-label={t('agentModels.use', { model })} title={t('agentModels.use', { model })}
        onCheckedChange={use => { setOpen(false); patch({ use }); }} />}
      toggle={expandable ? { open, onToggle: () => setOpen(value => !value), controls: `${id}-options`,
        label: t(open ? 'agentSettings.collapse' : 'agentSettings.expand', { name: model }) } : undefined}>
      <span className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
        <span>{model}</span>
        {aliases?.map(alias => <span key={alias} className="mt-type-close min-w-0 font-mono text-sm text-muted">{alias}</span>)}
      </span>
      {fresh && <Tag>{t('agentModels.new')}</Tag>}
    </SettingOpenRow>
    {expandable && <DisclosureBody open={open} className="min-w-0">
      <div id={`${id}-options`} className="row-inset grid grid-cols-[auto_minmax(0,1fr)_auto_auto] gap-x-2.5 gap-y-2 pb-3 @max-[32rem]/setting-list:grid-cols-[minmax(0,1fr)_auto_auto]">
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

  return <section aria-labelledby={`${id}-heading`} className="row-lines min-w-0 space-y-2 py-3">
    <div className="row-inset space-y-2">
    {listed && <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <h4 id={`${id}-heading`} className="font-normal">{t('agentSettings.choices')}</h4>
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
    </div>
    {hasRows && <div data-fold-surface className="row-lines">
      {visible.map(render)}
      {!!unused.length && <>
        <details open={showUnused} onToggle={event => setShowUnused(event.currentTarget.open)}>
          <DisclosureSummary className="row-press justify-between gap-4 py-2 text-sm text-muted">
            {t('agentModels.unused', { count: unused.length })}<DisclosureChevron open={showUnused} />
          </DisclosureSummary>
        </details>
        <DisclosureBody open={showUnused}><div className="row-lines">{unused.map(render)}</div></DisclosureBody>
      </>}
    </div>}
  </section>;
}
