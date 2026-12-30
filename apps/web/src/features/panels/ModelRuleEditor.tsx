import { useId, useState, type ComponentProps, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { modelRuleId, modelOrderKey, type ModelOrderKey, type ModelRuleState } from '@alpacawork/contract';
import { Button } from '@/components/ui/button';
import { Disclosure, DisclosureBody } from '@/components/ui/disclosure';
import { Message } from '@/components/ui/message';
import { NativeSelect } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { CapCentred } from '@/components/ui/text-mark';
import { HelpTip } from '@/components/ui/tip';
import { SETTING_FIELD } from '@/components/settings/SettingControl';
import { SettingDisclosure } from '@/components/settings/SettingDisclosure';
import { SettingList } from '@/components/settings/SettingList';
import { SettingOpenRow } from '@/components/settings/SettingOpenRow';
import { SettingRow } from '@/components/settings/SettingRow';
import { AgentLabel } from '@/features/people/AgentLabel';
import { launchName, modelLabel } from '@/domain/agent-label';
import { isoOfLocalInput, localInputOf } from '@/domain/time';
import { AiStack, StackCard, useStackRole } from './AiStack';
import { activeStackRows, launched, pinStackOrder, syncAiStacks, type StackRowDraft } from './ai-stack-draft';
import { draftAdapter, type AgentDraft } from './agent-settings-draft';
import { defaultOrder, draftOf, excludes, rootOrder, type Draft, type OrderDraft, type Scope, type modelTable } from './model-draft';

export type EditorContext = {
  table: ReturnType<typeof modelTable>;
  scopes: Scope[];
  name: (scope: Scope) => string;
  orderSource: (key: ModelOrderKey) => string;
  followsText: (key: ModelOrderKey, followed: ModelOrderKey) => string;
  agents: AgentDraft[];
  change: (...rows: Draft[]) => void;
};
export function candidateModelName(candidate: StackRowDraft, agents: AgentDraft[]) {
  const profile = agents.find(agent => agent.name === candidate.agent);
  return launchName({ ...candidate, values: { ...candidate.values, ...launched(agents, candidate) }, adapter: (profile && draftAdapter(profile)) ?? candidate.agent });
}
const pinRows = (rows: StackRowDraft[]) => rows.map(({ automatic: _, ...candidate }) => candidate);
/** One of the parts folded under a row's order. Its heading says what of it differs from the usual. */
export function Fold({ title, note, children, ...fold }: { title: string; note?: string }
  & Omit<ComponentProps<typeof Disclosure>, 'summary' | 'count' | 'rowClassName' | 'bodyClassName' | 'className'>) {
  return <SettingDisclosure {...fold} className="min-w-0"
    summary={<>
      <span className="flex-none">{title}</span>
      <span className="min-w-0 flex-1 truncate text-end text-sm text-muted">{note}</span>
    </>}>{children}</SettingDisclosure>;
}

/** The info mark after a part's name, telling what the part does. */
function Help({ name, children }: { name: string; children: ReactNode }) {
  const { t } = useTranslation('panels');
  return <HelpTip label={t('models.help', { name })} heading={name} trigger={{ 'data-model-help': true }} align="start" className="w-80 text-sm">
    <div className="mt-1 space-y-2 text-pretty [word-break:auto-phrase]">{children}</div>
  </HelpTip>;
}

/** A work's name and use, folded, with what the two decide told beside their heading: the choice of the work, and so of its model. */
export function DefinitionFold({ open, toggle, children }: { open: boolean; toggle: (open: boolean) => void; children: ReactNode }) {
  const { t } = useTranslation('panels');
  const body = useId();
  const title = t('models.definition');
  return <div className="min-w-0">
    <SettingOpenRow toggle={{ open, onToggle: () => toggle(!open), controls: body, label: title }}>
      <span>{title}</span>
      <CapCentred><Help name={title}>
        <p>{t('models.definitionHelp.choice')}</p>
        <p>{t('models.definitionHelp.otherwise')}</p>
        <p>{t('models.definitionHelp.write')}</p>
      </Help></CapCentred>
    </SettingOpenRow>
    <DisclosureBody id={body} open={open} eager>{children}</DisclosureBody>
  </div>;
}

export function Description({ value, update }: { value: string; update: (text: string) => void }) {
  const { t } = useTranslation('panels');
  return (
    <label className="grid min-w-0 gap-1 text-sm text-muted">
      <span className="flex flex-wrap justify-between gap-1">
        {t('models.description')}
        <span className={value.length > 100 ? 'text-warn' : undefined}>
          {value.length} / {t('models.guide')}
        </span>
      </span>
      <Textarea
        className="min-h-0 text-ink"
        rows={2}
        value={value}
        maxLength={400}
        onChange={(event) => update(event.target.value)}
      />
    </label>
  );
}

/** Keeps the text as typed: a year half typed is an old date, which would not come back from its instant the same. */
function ExpiryInput({ id, until, update }: { id: string; until: string; update: (until: string) => void }) {
  const [typed, type] = useState('');
  return <Input id={id} data-expiry type="datetime-local" className="w-auto min-w-0 @max-[32rem]/setting-list:w-full" value={isoOfLocalInput(typed) === until ? typed : localInputOf(until)}
    onChange={event => { type(event.target.value); update(isoOfLocalInput(event.target.value)); }} />;
}

/** A week from now on the hour: a date to correct, not one to fill in. */
function nextWeek() {
  const day = new Date();
  day.setDate(day.getDate() + 7);
  day.setMinutes(0, 0, 0);
  return day.toISOString();
}

/** How long the row's order is used. A trial is started by the AI that proposed it, so here it is only kept or ended. */
function Period({ row, context }: { row: OrderDraft; context: EditorContext }) {
  const { t } = useTranslation('panels');
  const id = useId();
  const { change, agents, table } = context;
  // What the order goes back to: the one in use now, or the one it stands over when it is the first here.
  const active = row.base?.active;
  const before = !active ? table.resolve(row.key, true) : active.state === 'normal' ? draftOf(row.key, row.base) : undefined;
  const back = before && !before.order.cleared ? table.listed(before)[0] : undefined;
  return <>
    <SettingRow id={`${id}-mode`} layout="drop" label={t('models.mode')} help={<Help name={t('models.mode')}>
      <p>{t('models.modeHelp.use')}</p>
      <dl className="space-y-2">
        {(['normal', 'temporary'] as const).map(state => <div key={state}>
          <dt className="font-medium">{t(`models.${state}`)}</dt><dd className="text-muted">{t(`models.modeHelp.${state}`)}</dd>
        </div>)}
      </dl>
    </Help>}>
      <NativeSelect id={`${id}-mode`} variant="field" className={SETTING_FIELD} value={row.state}
        onChange={event => {
          const state = event.target.value as ModelRuleState;
          change({ ...row, state, until: state === 'normal' ? '' : row.until || nextWeek() });
        }}>
        <option value="normal">{t('models.normal')}</option>
        <option value="temporary">{t('models.temporary')}</option>
        {(row.state === 'trial' || row.base?.active?.state === 'trial') && <option value="trial">{t('models.trial')}</option>}
      </NativeSelect>
    </SettingRow>
    {row.state !== 'normal' && <SettingRow id={`${id}-until`} layout="drop" label={t('models.until')} hint={back ? t('models.untilBack', { model: candidateModelName(back, agents).full }) : t('models.untilHint')}>
      <ExpiryInput id={`${id}-until`} until={row.until} update={until => change({ ...row, until })} />
    </SettingRow>}
    {row.state === 'trial' && <div data-reviewer>
      <AiStack title={t('models.reviewer')} single kind="tasks" agents={agents} rows={row.reviewer} onChange={(reviewer) => change({ ...row, reviewer })} />
    </div>}
  </>;
}

/** The projects whose policy a project's work row goes before. */
function PreferTo({ row, context }: { row: OrderDraft; context: EditorContext }) {
  const { t } = useTranslation('panels');
  const { change, scopes, name } = context, { key, order } = row;
  const preferable = key.project && key.work && !key.target ? scopes.filter(scope => scope !== null) : [];
  if (!preferable.length) return null;
  return <Fold title={t('models.preferTitle')} note={order.preferTo.length ? order.preferTo.map(name).join(', ') : undefined}>
    <fieldset className="row-inset grid gap-1 pb-2">
      <legend className="pb-1 text-sm text-muted">{t('models.prefer')}</legend>
      {preferable.map(scope => <label key={scope} className="flex min-h-8 items-center gap-2 text-base narrow:min-h-11">
        <input type="checkbox" name="prefer-to" className="size-4 flex-none accent-ink" checked={order.preferTo.includes(scope)} onChange={(event) => change({ ...row, order: { ...order,
          preferTo: event.target.checked ? [...order.preferTo, scope] : order.preferTo.filter((item) => item !== scope) } })} />
        {name(scope)}
      </label>)}
    </fieldset>
  </Fold>;
}

/** What happens once every AI of an order has failed: a choice where the order is edited, words where it is followed. */
function AfterLast({ rule, order, context, onChange }: {
  rule: ModelOrderKey; order: OrderDraft; context: EditorContext; onChange?: (fixed: boolean) => void;
}) {
  const { t, i18n } = useTranslation('panels');
  const id = useId();
  const { table, orderSource } = context;
  // Choosing to go on is said by where it would lead, also while the order stops.
  const next = table.continuation(rule, { ...order, fixed: false });
  // Named by where they are, so an order followed in another scope under the same name is said once. The coordinator is
  // not one of those the Default is for, so to it the Default goes by its whole name.
  const named = (each: OrderDraft) => rule.coordinator || !defaultOrder(each.key);
  const names = [...new Set(next.filter(named).map(each => defaultOrder(each.key) ? orderSource(each.key) : t('models.quotedName', { name: orderSource(each.key) })))];
  const reachesDefault = next.some(each => !named(each));
  const goesOn = names.length
    ? t(reachesDefault ? 'models.afterParents' : 'models.afterParentsOnly', { names: new Intl.ListFormat(i18n.resolvedLanguage, { type: 'unit' }).format(names) })
    : t('models.afterDefault');
  const stops = t('models.afterStop');
  return <div>
    <SettingRow id={id} group={!onChange} layout="drop" label={t('models.after')}>
      {onChange ? <NativeSelect id={id} data-after-last variant="field" className="max-w-full min-w-0 @max-[32rem]/setting-list:w-full" value={order.fixed ? 'stop' : 'continue'}
        onChange={event => onChange(event.target.value === 'stop')}>
        <option value="continue">{goesOn}</option>
        <option value="stop">{stops}</option>
      </NativeSelect> : <span className="text-base text-muted">{order.fixed ? stops : goesOn}</span>}
    </SettingRow>
    {!order.fixed && !table.followers(rule, order).length && <p className="row-inset pb-3 text-sm text-muted">{t('models.afterNone')}</p>}
  </div>;
}

export function ModelRuleEditor({ rule, context, children }: { rule: ModelOrderKey; context: EditorContext;
  /** The row's own folds, shown before the order's. */
  children?: ReactNode }) {
  const { t } = useTranslation('panels');
  const role = useStackRole();
  const { table, agents, change, followsText } = context;
  const row = table.read(rule);
  const active = table.resolve(rule);
  const local = active && modelRuleId(active.key) === modelRuleId(rule);
  const inherited = local ? table.resolve(rule, true) : active;
  const common = rootOrder(rule);
  const shared = rule.coordinator ? table.resolve(modelOrderKey(null)) : undefined;
  // The input's AI without an order of its own starts from the default's, or from the enabled agents when that has none.
  const automatic = rule.coordinator && !shared?.order.prefix.length;
  const rows = automatic
    ? syncAiStacks({ aiStack: row.rows, coordinatorAiStack: row.rows }, agents, { tasks: row.fixed, coordinator: row.fixed }).coordinatorAiStack
    : common && !rule.coordinator ? active?.rows ?? row.rows : row.rows;
  const visible = activeStackRows(rows, agents);
  const followed = !local && !automatic && !!inherited && (rule.coordinator || !common);
  const candidates = followed ? table.listed(inherited) : [];
  const models = candidates.map(candidate => candidateModelName(candidate, agents));
  const none = followed ? inherited.fixed && !candidates.length : row.fixed && visible.every(each => excludes(row.order.exclude, each, agents));
  const copy = () => {
    const source = inherited ?? draftOf(rule);
    // An order that is still tried after this one keeps its own fallbacks, so only its first AI is taken over.
    const goesOn = table.continuation(rule, { ...source, key: rule, fixed: false }).some(each => modelRuleId(each.key) === modelRuleId(source.key));
    change({
      ...source,
      restore: undefined,
      key: rule,
      base: row.base,
      state: 'normal',
      until: '',
      reviewer: [],
      fixed: !goesOn && source.fixed,
      rows: pinRows(goesOn ? table.listed(source).slice(0, 1) : source.rows),
      order: { ...source.order, preferTo: [] },
    });
  };
  return (
    <SettingList data-rule={modelRuleId(rule)}>
      {row.restore && <div className="row-inset py-2"><Message size="line" tone="info" title={t(row.dropsExpiry ? 'models.restoringEndless' : 'models.restoring', { version: row.restore })} /></div>}
      {row.base?.expiry === 'expired' && <div className="row-inset py-2 text-sm text-muted">{t('models.expired')}</div>}
      {row.base?.reviewTarget && <div className="row-inset py-2 text-sm text-warn">{t('models.missingTarget')}</div>}
      {followed ? <StackCard title={t('models.order')} lead={followsText(rule, inherited.key)}
        action={<Button variant="outline" onClick={copy}>{t('models.override')}</Button>}>
        <ol className="list-none p-0">
          {candidates.map((candidate, index) => (
            <li className="flex min-h-11 items-center gap-3 border-t border-line py-2 text-base" key={candidate.id}>
              <span className="min-w-12 flex-none text-muted">{role(index)}</span>
              <AgentLabel agent={candidate.agent} label={modelLabel(models[index]!.full, models)} />
            </li>
          ))}
        </ol>
      </StackCard> : <AiStack
        title={t('models.order')}
        lead={t(defaultOrder(rule) ? 'models.orderLeadOnly' : 'models.orderLead')}
        kind={rule.coordinator ? 'coordinator' : 'tasks'}
        rows={visible}
        agents={agents}
        excluded={each => excludes(row.order.exclude, each, agents)}
        onChange={(next) => change({ ...row, rows: pinStackOrder(next, rows, agents) })}
      />}
      {!followed && rows.length > visible.length && <p className="row-inset py-3 text-sm text-muted">
        {t('models.disabled', { names: [...new Set(rows.filter(each => !visible.includes(each)).map(each => each.agent))].join(', ') })}
      </p>}
      {!defaultOrder(followed ? inherited.key : rule) && <AfterLast rule={rule} order={followed ? inherited : { ...row, rows }} context={context}
        onChange={followed ? undefined : fixed => change({ ...row, fixed, rows: fixed ? pinRows(rows) : row.rows })} />}
      {none && <div className="row-inset py-3"><Message size="line" tone="error" title={t('models.unavailable')} /></div>}
      {!followed && <Period row={row} context={context} />}
      {children}
      {!followed && <PreferTo row={row} context={context} />}
    </SettingList>
  );
}
