import { useId, useState, type ComponentProps, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { modelRuleId, modelOrderKey, modelRulesReadResultSchema, type ModelExclusion, type ModelOrderKey, type ModelRuleState } from '@alpacawork/contract';
import { commandRoute } from '@alpacawork/contract/command-path';
import { api } from '@/data/resources';
import { useWorkspaceInfo } from '@/data/queries';
import { Button } from '@/components/ui/button';
import { DisclosureSummary } from '@/components/ui/caret';
import { DisclosureChevron } from '@/components/ui/disclosure';
import { FieldHint } from '@/components/ui/field';
import { Icon } from '@/components/ui/icon';
import { Message } from '@/components/ui/message';
import { NativeSelect } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { Tag } from '@/components/ui/tag';
import { SettingList } from '@/components/settings/SettingList';
import { SettingRow } from '@/components/settings/SettingRow';
import { AgentLabel } from '@/features/people/AgentLabel';
import { launchName, modelLabel } from '@/domain/agent-label';
import { exclusionText } from '@/domain/model-exclusion';
import { formatCalendarDate, formatClock, isoOfLocalInput, localInputOf } from '@/domain/time';
import { useChoiceText } from '@/features/forms/choice-text';
import { AiStack, StackCard, useStackRole } from './AiStack';
import { activeStackRows, launched, pinStackOrder, rowChoices, syncAiStacks, type StackRowDraft } from './ai-stack-draft';
import { draftAdapter, type AgentDraft } from './agent-settings-draft';
import { draftOf, excludes, fromVersion, launchSettings, orderChanges, rootOrder, type Draft, type OrderDraft, type Scope, type modelTable } from './model-draft';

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
/** An expiry as a person reads it: the day, with the year when it is not this one, and the time. */
const moment = (iso: string, locale: string) => `${formatCalendarDate(Date.parse(iso), Date.now(), locale)} ${formatClock(iso)}`;

/** The AIs of an order on one wrapping line, first to last. Two agents on the same model are told apart by their names. */
function Trail({ rows, agents, className }: { rows: StackRowDraft[]; agents: AgentDraft[]; className?: string }) {
  const names = rows.map(row => candidateModelName(row, agents));
  return <ol className={`flex min-w-0 list-none flex-wrap items-center gap-x-2 gap-y-1.5 p-0 text-sm ${className ?? ''}`}>
    {rows.map((row, index) => <li key={row.id} data-trail-agent={row.agent} className="flex min-w-0 max-w-full items-center gap-2">
      {index > 0 && <Icon name="arrowRight" className="size-3 flex-none text-soft" />}
      <AgentLabel agent={row.agent} label={modelLabel(names[index]!.full, names)} />
      {rows.some((other, at) => other.agent !== row.agent && names[at]!.full === names[index]!.full) && <span className="text-xs text-muted">{row.agent}</span>}
    </li>)}
  </ol>;
}

/** One of the parts folded under a row's order. Its heading says what of it differs from the usual. */
export function Fold({ title, note, children, onToggle, ...details }: ComponentProps<'details'> & { title: string; note?: string }) {
  const [opened, setOpened] = useState(!!details.open);
  return <details {...details} className="min-w-0 border-t border-line" onToggle={event => { setOpened(event.currentTarget.open); onToggle?.(event); }}>
    <DisclosureSummary className="min-h-11 gap-3 text-base narrow:min-h-11">
      <span className="flex-none">{title}</span>
      <span className="min-w-0 flex-1 truncate text-end text-sm text-muted">{note}</span>
      <DisclosureChevron open={opened} />
    </DisclosureSummary>
    <div className="grid min-w-0 gap-3 pt-1 pb-4">{children}</div>
  </details>;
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
      <textarea
        className="w-full rounded-md border border-line bg-bg p-2 text-base text-ink"
        rows={2}
        value={value}
        maxLength={400}
        onChange={(event) => update(event.target.value)}
      />
    </label>
  );
}

type Version = NonNullable<ReturnType<typeof modelRulesReadResultSchema.parse>['history']>[number];
/** How many versions show before the rest is asked for. */
const RECENT = 5;

/** Going back to a version would drop what the person has changed here, so it waits until that is saved or discarded. */
const unsaved = (row: OrderDraft, { table }: EditorContext) => table.isDraft(row.key) && !row.restore;

function History({ row, context }: { row: OrderDraft; context: EditorContext }) {
  const { t } = useTranslation('panels');
  const root = useWorkspaceInfo((info) => info.root);
  const [all, showAll] = useState(false);
  const key = modelRuleId(row.key);
  const history = useQuery({
    queryKey: ['model-history', root, key, row.base?.latestVersion],
    queryFn: ({ signal }) =>
      api.request(commandRoute('model/rules/get') + '?' + new URLSearchParams({ key, history: 'all' }), modelRulesReadResultSchema, signal),
  });
  if (history.isError) return <Button variant="ref" className="justify-self-start" onClick={() => history.refetch()}>{t('models.retry')}</Button>;
  const versions = [...history.data?.history ?? []].sort((a, b) => b.version - a.version);
  const shown = all ? versions : versions.slice(0, RECENT);
  return <>
    {unsaved(row, context) && <p className="text-sm text-muted">{t('models.restoreBlocked')}</p>}
    <ol className="list-none divide-y divide-line p-0">
      {shown.map((version, index) => <HistoryEntry key={version.id} version={version} previous={versions[index + 1]} row={row} context={context} />)}
    </ol>
    {versions.length > shown.length && <Button variant="quiet" className="justify-self-start" onClick={() => showAll(true)}>
      {t('models.olderVersions', { count: versions.length - shown.length })}
    </Button>}
    {row.key.work && <p className="text-xs text-muted">{t('models.rowId', { id: row.key.work })}</p>}
  </>;
}

/** One saved version: when and by whom, what it changed, the order it left, and the way back to it. */
function HistoryEntry({ version, previous, row, context }: {
  version: Version; previous?: Version; row: OrderDraft; context: EditorContext;
}) {
  const { t, i18n } = useTranslation('panels');
  const { t: changes } = useTranslation('changes');
  const choice = useChoiceText();
  const { agents, change, name } = context;
  const at = (entry: Version) => draftOf(row.key, row.base, entry);
  const now = at(version);
  const current = version.id === row.base?.activeVersion || !row.base?.active && !!now.order.cleared && version.version === row.base?.latestVersion;
  const list = (words: string[]) => new Intl.ListFormat(i18n.resolvedLanguage).format(words);
  const said = () => {
    if (now.order.cleared) return [t('models.cleared')];
    const before = previous && at(previous);
    const { first, added, removed, changed, reordered, fixed, ended, excluded, allowed, preferred, yielded } = orderChanges(before, now, agents);
    const known = [...before?.rows ?? [], ...now.rows].map(entry => ({ agent: entry.agent, full: candidateModelName(entry, agents).full }));
    const named = (entry: StackRowDraft) => {
      const { full } = candidateModelName(entry, agents);
      return known.some(other => other.agent !== entry.agent && other.full === full) ? `${full} · ${entry.agent}` : full;
    };
    /** With the settings a name leaves out, so two ways to run one model never read the same. */
    const described = (entry: StackRowDraft) => [named(entry), ...Object.entries(launchSettings(entry, agents))
      .filter(([key]) => key !== 'model' && key !== 'effort').map(([key, value]) => value === key ? value : `${choice.row(key)}: ${value}`)].join(' · ');
    const names = (rows: StackRowDraft[]) => list(rows.map(described));
    const lines = [
      ...(first ? [t('models.change.first')] : []),
      ...(added.length ? [t('models.change.added', { names: names(added) })] : []),
      ...changed.flatMap(({ from, to, settings }) => [
        ...(settings.some(({ key }) => key === 'effort') ? [t('models.change.changed', { from: named(from), to: named(to) })] : []),
        ...settings.filter(({ key }) => key !== 'effort').map(each => t('models.change.setting',
          { name: named(to), setting: choice.row(each.key), from: each.from ?? choice(null), to: each.to ?? choice(null) })),
      ]),
      ...(removed.length ? [t('models.change.removed', { names: names(removed) })] : []),
      ...(reordered ? [t('models.change.reordered')] : []),
      ...(fixed ? [t(now.fixed ? 'models.change.stop' : 'models.change.continue')] : []),
      ...(excluded.length ? [t('models.change.excluded', { names: list(excluded.map(exclusionText)) })] : []),
      ...(allowed.length ? [t('models.change.allowed', { names: list(allowed.map(exclusionText)) })] : []),
      ...(preferred.length ? [t('models.change.preferred', { names: list(preferred.map(name)) })] : []),
      ...(yielded.length ? [t('models.change.yielded', { names: list(yielded.map(name)) })] : []),
      ...(now.state !== 'normal' ? [t(now.state === 'trial' ? 'models.change.trial' : 'models.change.until',
        { date: moment(now.until, i18n.resolvedLanguage!), reviewer: names(now.reviewer) })] : []),
      ...(ended ? [t(ended === 'trial' ? 'models.change.trialEnded' : 'models.change.endless')] : []),
    ];
    return lines.length ? lines : [t('models.change.same')];
  };
  const reason = version.reason.status === 'recorded' ? t('models.reasonGiven', { reason: version.reason.text })
    : version.reason.status === 'restricted' ? changes('detail.reasonRestricted') : undefined;
  return <li className="grid gap-1.5 py-3 first:pt-0 wrap-anywhere">
    <div className="flex min-h-6 items-center justify-between gap-3 text-sm text-muted">
      <span className="min-w-0"><time dateTime={version.createdAt}>{moment(version.createdAt, i18n.resolvedLanguage!)}</time>
        {' · '}{t('models.' + version.origin)}{' · '}v{version.version}</span>
      {current ? <Tag>{t('models.current')}</Tag>
        : version.version === row.restore ? <Tag>{t('models.restorePending')}</Tag>
        : <Button variant="ref" className="flex-none narrow:min-h-11" disabled={unsaved(row, context)} aria-label={t('models.restoreVersion', { version: version.version })}
          onClick={() => change(fromVersion(row.key, row.base, version))}>{t('models.restore')}</Button>}
    </div>
    <ul className="list-none p-0 text-base">{said().map((line, index) => <li key={index}>{line}</li>)}</ul>
    {!!now.rows.length && <Trail rows={now.rows} agents={agents} className="text-muted" />}
    {reason && <p className="text-sm whitespace-pre-wrap text-muted">{reason}</p>}
  </li>;
}

/** The AIs an order never uses: each said in words, taken out one by one, and added by agent and model. */
function Exclusions({ row, agents, change }: { row: OrderDraft; agents: AgentDraft[]; change: EditorContext['change'] }) {
  const { t } = useTranslation('panels');
  const id = useId();
  const enabled = agents.filter(agent => agent.enabled !== false);
  const [agent, setAgent] = useState('');
  const [model, setModel] = useState('');
  const chosen = enabled.find(each => each.name === agent);
  const models = chosen ? rowChoices(chosen, {}).find(choice => choice.key === 'model')?.candidates.filter(value => value !== null) ?? [] : [];
  const set = (exclude: ModelExclusion[]) => change({ ...row, order: { ...row.order, exclude } });
  const next: ModelExclusion = { agent, ...(model && { model }) };
  const listed = row.order.exclude.some(rule => exclusionText(rule) === exclusionText(next));
  return <div role="group" aria-labelledby={id} className="grid gap-2 border-t border-line pt-3">
    <div>
      <h4 id={id} className="text-base font-normal">{t('models.exclude')}</h4>
      <FieldHint className="mt-type-close">{t('models.excludeHint')}</FieldHint>
    </div>
    {!!row.order.exclude.length && <ul className="list-none divide-y divide-line p-0">
      {row.order.exclude.map((rule, index) => {
        const text = exclusionText(rule);
        return <li key={index} className="flex min-h-10 items-center justify-between gap-2 text-base wrap-anywhere narrow:min-h-11">
          {text}
          <Button type="button" variant="quiet" size="bar" aria-label={t('models.excludeRemove', { name: text })} title={t('models.excludeRemove', { name: text })}
            onClick={() => set(row.order.exclude.filter((_, at) => at !== index))}><Icon name="close" className="size-4" /></Button>
        </li>;
      })}
    </ul>}
    <div className="flex flex-wrap items-center gap-2">
      <NativeSelect className="narrow:grow" aria-label={t('models.excludeAgent')} value={agent} onChange={event => { setAgent(event.target.value); setModel(''); }}>
        <option value="">{t('models.excludeChoose')}</option>
        {enabled.map(each => <option key={each.id} value={each.name}>{each.name}</option>)}
      </NativeSelect>
      {!!models.length && <NativeSelect className="narrow:grow" aria-label={t('models.excludeModel')} value={model} onChange={event => setModel(event.target.value)}>
        <option value="">{t('models.excludeAllModels')}</option>
        {models.map(each => <option key={each} value={each!}>{each}</option>)}
      </NativeSelect>}
      <Button type="button" variant="outline" disabled={!chosen || listed} onClick={() => {
        set([...row.order.exclude, next]);
        setAgent('');
        setModel('');
      }}>{t('models.confirmAdd')}</Button>
    </div>
  </div>;
}

/** Keeps the text as typed: a year half typed is an old date, which would not come back from its instant the same. */
function ExpiryInput({ id, until, update }: { id: string; until: string; update: (until: string) => void }) {
  const [typed, type] = useState('');
  return <Input id={id} data-expiry type="datetime-local" className="w-auto min-w-0 @max-[32rem]/setting-list:w-full" value={isoOfLocalInput(typed) === until ? typed : localInputOf(until)}
    onChange={event => { type(event.target.value); update(isoOfLocalInput(event.target.value)); }} />;
}

function Advanced({ row, context }: { row: OrderDraft; context: EditorContext }) {
  const { t, i18n } = useTranslation('panels');
  const id = useId();
  const { change, agents, scopes, name } = context;
  const { key, base } = row;
  const trial = key.project && key.work && (base?.active?.state === 'normal' || base?.active?.returnVersion);
  const preferable = key.project && key.work && !key.target ? scopes.filter(scope => scope !== null) : [];
  const note = [
    ...(row.state === 'normal' ? [] : [Number.isFinite(Date.parse(row.until))
      ? t('models.endsOn', { date: moment(row.until, i18n.resolvedLanguage!) }) : t('models.' + row.state)]),
    ...(row.order.exclude.length ? [t('models.excludedCount', { count: row.order.exclude.length })] : []),
    ...(row.order.preferTo.length ? [t('models.preferred')] : []),
  ].join(' · ');
  return <Fold title={t('models.advanced')} note={note} data-details>
    {/* Rows of the panel they stand in, so they take no room of their own at the sides. */}
    <SettingList className="[--row-inset:0px]">
      <SettingRow id={`${id}-mode`} layout="drop" label={t('models.mode')} hint={row.state === 'normal' ? undefined : t('models.untilHint')}>
        <NativeSelect id={`${id}-mode`} variant="field" className="w-44 max-w-full min-w-0 @max-[32rem]/setting-list:w-full" value={row.state}
          onChange={(event) => change({ ...row, state: event.target.value as ModelRuleState })}>
          <option value="normal">{t('models.normal')}</option>
          <option value="temporary">{t('models.temporary')}</option>
          {trial && <option value="trial">{t('models.trial')}</option>}
        </NativeSelect>
      </SettingRow>
      {row.state !== 'normal' && <SettingRow id={`${id}-until`} layout="drop" label={t('models.until')}>
        <ExpiryInput id={`${id}-until`} until={row.until} update={until => change({ ...row, until })} />
      </SettingRow>}
    </SettingList>
    {row.state === 'trial' && <div data-reviewer>
      <AiStack title={t('models.reviewer')} single kind="tasks" agents={agents} rows={row.reviewer} onChange={(reviewer) => change({ ...row, reviewer })} />
    </div>}
    <Exclusions row={row} agents={agents} change={change} />
    {!!preferable.length && <fieldset className="grid gap-1 border-t border-line pt-3">
      <legend className="sr-only">{t('models.prefer')}</legend>
      <span aria-hidden className="text-base">{t('models.prefer')}</span>
      {preferable.map(scope => <label key={scope} className="flex min-h-8 items-center gap-2 text-base narrow:min-h-11">
        <input type="checkbox" checked={row.order.preferTo.includes(scope)} onChange={(event) => change({ ...row, order: { ...row.order,
          preferTo: event.target.checked ? [...row.order.preferTo, scope] : row.order.preferTo.filter((item) => item !== scope) } })} />
        {name(scope)}
      </label>)}
    </fieldset>}
  </Fold>;
}

/** What happens once every AI of an order has failed: a choice where the order is edited, words where it is followed. */
function AfterLast({ rule, order, context, onChange }: {
  rule: ModelOrderKey; order: OrderDraft; context: EditorContext; onChange?: (fixed: boolean) => void;
}) {
  const { t, i18n } = useTranslation('panels');
  const id = useId();
  const { table, agents, orderSource } = context;
  // Named by where they are, so an order followed in another scope under the same name is said once.
  const names = [...new Set(table.continuation(rule, order).map(next => orderSource(next.key)))].map(name => t('models.quotedName', { name }));
  const goesOn = names.length ? t('models.afterContinue', { names: new Intl.ListFormat(i18n.resolvedLanguage, { type: 'unit' }).format(names) }) : t('models.afterOthers');
  const stops = t('models.afterStop');
  const followers = order.fixed ? [] : table.followers(rule, order);
  return <div className="grid gap-2 border-t border-line px-4 py-3 narrow:px-3">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
      <label htmlFor={onChange && id} className="text-base">{t('models.after')}</label>
      {onChange ? <NativeSelect id={id} data-after-last className="narrow:w-full" value={order.fixed ? 'stop' : 'continue'}
        onChange={event => onChange(event.target.value === 'stop')}>
        <option value="continue">{goesOn}</option>
        <option value="stop">{stops}</option>
      </NativeSelect> : <span className="text-base text-muted">{order.fixed ? stops : goesOn}</span>}
    </div>
    {!order.fixed && (followers.length ? <Trail rows={followers} agents={agents} className="text-muted" />
      : <p className="text-sm text-muted">{t('models.afterNone')}</p>)}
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
  const candidates = followed ? activeStackRows(inherited.rows, agents).filter(each => !excludes(inherited.order.exclude, each, agents)) : [];
  const models = candidates.map(candidate => candidateModelName(candidate, agents));
  const copy = () => {
    const source = inherited ?? draftOf(rule);
    change({
      ...source,
      restore: undefined,
      key: rule,
      base: row.base,
      state: 'normal',
      until: '',
      reviewer: [],
      rows: pinRows(source.rows),
      order: { ...source.order, preferTo: [] },
    });
  };
  return (
    <div className="grid min-w-0 gap-3" data-rule={modelRuleId(rule)}>
      {row.restore && <Message size="line" tone="info" title={t(row.dropsExpiry ? 'models.restoringEndless' : 'models.restoring', { version: row.restore })} />}
      {row.base?.expiry === 'expired' && <div className="text-sm text-muted">{t('models.expired')}</div>}
      {row.base?.reviewTarget && <div className="text-sm text-warn">{t('models.missingTarget')}</div>}
      {followed ? (
        <StackCard title={t('models.order')} lead={followsText(rule, inherited.key)}
          action={<Button variant="outline" onClick={copy}>{t('models.override')}</Button>}>
          <ol className="list-none p-0">
            {candidates.map((candidate, index) => (
              <li className="flex min-h-11 items-center gap-3 border-t border-line px-4 py-2 text-base narrow:px-3" key={candidate.id}>
                <span className="min-w-12 flex-none text-muted">{role(index)}</span>
                <AgentLabel agent={candidate.agent} label={modelLabel(models[index]!.full, models)} />
              </li>
            ))}
          </ol>
          <AfterLast rule={rule} order={inherited} context={context} />
          {inherited.fixed && !candidates.length && <Message size="line" tone="error" className="px-4 pb-3" title={t('models.unavailable')} />}
        </StackCard>
      ) : (
        <AiStack
          title={t('models.order')}
          lead={t('models.orderLead')}
          kind={rule.coordinator ? 'coordinator' : 'tasks'}
          rows={visible}
          agents={agents}
          excluded={each => excludes(row.order.exclude, each, agents)}
          onChange={(next) => change({ ...row, rows: pinStackOrder(next, rows, agents) })}
          footer={<>
            {rows.length > visible.length && <p className="border-t border-line px-4 py-3 text-sm text-muted narrow:px-3">
              {t('models.disabled', { names: [...new Set(rows.filter(each => !visible.includes(each)).map(each => each.agent))].join(', ') })}
            </p>}
            <AfterLast rule={rule} order={{ ...row, rows }} context={context}
              onChange={fixed => change({ ...row, fixed, rows: fixed ? pinRows(rows) : row.rows })} />
            {row.fixed && visible.every(each => excludes(row.order.exclude, each, agents)) && <Message size="line" tone="error" className="px-4 pb-3" title={t('models.unavailable')} />}
          </>}
        />
      )}
      <div className="min-w-0">
        {children}
        {!followed && <Advanced row={row} context={context} />}
        {!!row.base?.latestVersion && <HistoryFold row={row} context={context} />}
      </div>
    </div>
  );
}

/** The versions are read only once the fold is opened. */
function HistoryFold({ row, context }: { row: OrderDraft; context: EditorContext }) {
  const { t } = useTranslation('panels');
  const [open, setOpen] = useState(false);
  return <Fold title={t('models.history')} note={t('models.versionCount', { count: row.base!.latestVersion })} onToggle={event => setOpen(event.currentTarget.open)}>
    {open && <History row={row} context={context} />}
  </Fold>;
}
