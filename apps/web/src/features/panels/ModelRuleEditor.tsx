import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { modelOrderKey, modelRuleRowSchema, modelRulesReadResultSchema, type ModelOrderKey, type ModelRuleState,
  type ModelRuleView, type ModelRuleKey } from '@alpacawork/contract';
import { commandRoute } from '@alpacawork/contract/command-path';
import { api } from '@/data/resources';
import { useWorkspaceInfo } from '@/data/queries';
import { Button } from '@/components/ui/button';
import { DisclosureSummary } from '@/components/ui/caret';
import { FieldError } from '@/components/ui/field';
import { Icon } from '@/components/ui/icon';
import { NativeSelect } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { AgentLabel } from '@/features/people/AgentLabel';
import { launchName, modelLabel } from '@/domain/agent-label';
import { AiStack } from './AiStack';
import { activeStackRows, pinStackOrder, syncAiStacks, type StackRowDraft } from './ai-stack-draft';
import { draftAdapter, type AgentDraft } from './agent-settings-draft';
import {
  id,
  draftOf,
  clearedOrder,
  fromVersion,
  rootOrder,
  type Draft,
  type OrderDraft,
  type Scope,
  type modelTable,
} from './model-draft';

export type EditorContext = {
  table: ReturnType<typeof modelTable>;
  scopes: Scope[];
  name: (scope: Scope) => string;
  orderSource: (key: ModelOrderKey) => string;
  agents: AgentDraft[];
  change: (...rows: Draft[]) => void;
  dirty: boolean;
};
const summary = (rows: StackRowDraft[]) =>
  rows.map((row) => [row.values.model || row.agent, row.values.effort, row.values.fast].filter(Boolean).join(' ')).join(' → ');
export function candidateModelName(candidate: StackRowDraft, agents: AgentDraft[]) {
  const profile = agents.find(agent => agent.name === candidate.agent);
  return launchName({ ...candidate, adapter: (profile && draftAdapter(profile)) ?? candidate.agent });
}

const pinRows = (rows: StackRowDraft[]) => rows.map(({ automatic: _, ...candidate }) => candidate);

function ModelDisclosureSummary({ children }: { children: ReactNode }) {
  return <DisclosureSummary className="gap-2 py-2 narrow:min-h-11">
    <Icon name="down" className="size-3 flex-none text-muted group-open/model-details:rotate-180" />
    <span className="min-w-0 wrap-anywhere">{children}</span>
  </DisclosureSummary>;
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

function RuleHistory({ rule, latest, render }: { rule: ModelRuleKey; latest: number | undefined;
  render: (version: NonNullable<ReturnType<typeof modelRulesReadResultSchema.parse>['history']>[number]) => React.ReactNode }) {
  const { t } = useTranslation('panels');
  const { t: changes } = useTranslation('changes');
  const root = useWorkspaceInfo((info) => info.root);
  const key = id(rule);
  const history = useQuery({
    queryKey: ['model-history', root, key, latest],
    queryFn: ({ signal }) =>
      api.request(commandRoute('model/rules/get') + '?' + new URLSearchParams({ key, history: 'all' }), modelRulesReadResultSchema, signal),
  });
  return (
    <div className="grid gap-1">
      {rule.work && <span className="font-mono text-xs text-muted">{t('models.rowId', { id: rule.work })}</span>}
      {history.isError && (
        <Button variant="ref" onClick={() => history.refetch()}>
          {t('models.retry')}
        </Button>
      )}
      {history.data?.history?.map((version) => (
          <div key={version.id} className="border-t border-line py-2 text-sm wrap-anywhere">
            <div>v{version.version} · {new Date(version.createdAt).toLocaleString()} · {t('models.' + version.origin)}</div>
            <div className="whitespace-pre-wrap">
              {version.reason.status === 'recorded' ? version.reason.text :
                changes(version.reason.status === 'restricted' ? 'detail.reasonRestricted' : 'detail.reasonEmpty')}
            </div>
            {render(version)}
          </div>
      ))}
    </div>
  );
}

function History({ row, context }: { row: OrderDraft; context: EditorContext }) {
  const { t } = useTranslation('panels');
  return <RuleHistory rule={row.key} latest={row.base?.latestVersion} render={version => {
    const current = version.id === row.base?.activeVersion ||
      (!row.base?.active && 'cleared' in version.content && version.version === row.base?.latestVersion);
    const snap = fromVersion(row.key, row.base, version);
    return <>
      <p className="text-muted">
        {snap.order.cleared ? t('models.cleared') : summary(snap.rows) + (snap.fixed ? ' · ' + t('models.fixed') : '')}
      </p>
      {current ? <span className="text-muted">{t('models.current')}</span> :
        <Button variant="ref" disabled={context.dirty} onClick={() => context.change(snap)}>{t('models.restore')}</Button>}
    </>;
  }} />;
}

export function RowHistory({ view, context }: { view: ModelRuleView; context: EditorContext }) {
  const { t } = useTranslation('panels');
  const [open, setOpen] = useState(false);
  const { key, latest, latestVersion } = view;
  if (key.kind !== 'row' || !latest) return null;
  const row = modelRuleRowSchema.parse(latest.content);
  return <details className="group/model-details min-w-0 text-sm" onToggle={event => setOpen(event.currentTarget.open)}>
    <ModelDisclosureSummary>{row.name} <span className="font-mono text-xs text-muted">{key.work}</span></ModelDisclosureSummary>
    {open && <RuleHistory rule={key} latest={latestVersion} render={version => {
      const definition = modelRuleRowSchema.parse(version.content);
      return <>
        <p className="text-muted">{definition.name}</p>
        {definition.description && <p className="text-muted">{definition.description}</p>}
        {!definition.deleted && <Button variant="ref" disabled={context.dirty}
          onClick={() => context.change({ key, base: view, definition, restore: version.version })}>
          {t('models.restore')}
        </Button>}
      </>;
    }} />}
  </details>;
}

function Advanced({ row, context }: { row: OrderDraft; context: EditorContext }) {
  const { t } = useTranslation('panels');
  const [open, setOpen] = useState(false);
  const { change, agents, scopes, name } = context;
  const { key, base } = row;
  const trial =
    key.project &&
    key.work &&
    (base?.active?.state === 'normal' || base?.active?.returnVersion);
  return (
    <details className="group/model-details min-w-0 text-sm text-muted" data-details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <ModelDisclosureSummary>
        {t('models.advanced')}
        {row.state !== 'normal' && ' · ' + t('models.' + row.state)}
      </ModelDisclosureSummary>
      <div className="grid min-w-0 gap-3 py-2 text-ink">
        {row.restore && <span>{t('models.restoring', { version: row.restore })}</span>}
        <NativeSelect
          data-mode
          aria-label={t('models.mode')}
          value={row.state}
          onChange={(event) => change({ ...row, state: event.target.value as ModelRuleState })}
        >
          <option value="normal">{t('models.normal')}</option>
          <option value="temporary">{t('models.temporary')}</option>
          {trial && <option value="trial">{t('models.trial')}</option>}
        </NativeSelect>
        {row.state !== 'normal' && (
          <label>
            {t('models.until')}
            <Input
              data-expiry
              placeholder="2030-12-31T18:00:00+09:00"
              value={row.until}
              onChange={(event) => change({ ...row, until: event.target.value })}
            />
          </label>
        )}
        {row.state === 'trial' && (
          <div data-reviewer>
            <AiStack
              title={t('models.reviewer')}
              single
              kind="tasks"
              agents={agents}
              rows={row.reviewer}
              onChange={(reviewer) => change({ ...row, reviewer })}
            />
          </div>
        )}
        {key.project && key.work && !key.target && (
          <div className="grid gap-2">
            {t('models.prefer')}
            {scopes.map(
              (scope) =>
                scope && (
                  <label key={scope}>
                    <input
                      type="checkbox"
                      checked={row.order.preferTo.includes(scope)}
                      onChange={(event) =>
                        change({
                          ...row,
                          order: {
                            ...row.order,
                            preferTo: event.target.checked
                              ? [...row.order.preferTo, scope]
                              : row.order.preferTo.filter((item) => item !== scope),
                          },
                        })
                      }
                    />{' '}
                    {name(scope)}
                  </label>
                ),
            )}
          </div>
        )}
        <label>
          {t('models.exclude')}
          <Input
            data-format
            placeholder='[{"agent":"codex","values":{"fast":"fast"}}]'
            value={row.exclude === '[]' ? '' : row.exclude}
            onChange={(event) => change({ ...row, exclude: event.target.value || '[]' })}
          />
        </label>
        {open && !!base?.latestVersion && <div className="grid gap-2">
          <strong>{t('models.history')}</strong>
          <History row={row} context={context} />
        </div>}
      </div>
    </details>
  );
}

export function ModelRuleEditor({ rule, context }: { rule: ModelOrderKey; context: EditorContext }) {
  const { t } = useTranslation('panels');
  const { table, agents, change, name, orderSource } = context;
  const row = table.read(rule);
  const active = table.resolve(rule);
  const local = active && id(active.key) === id(rule);
  const inherited = local ? table.resolve(rule, true) : active;
  const kind = rule.coordinator ? 'coordinator' : 'tasks';
  const common = rootOrder(rule);
  const shared = kind === 'coordinator' ? table.resolve(modelOrderKey(null)) : undefined;
  const rows =
    rule.coordinator && !shared?.order.prefix.length
      ? syncAiStacks({ aiStack: row.rows, coordinatorAiStack: row.rows }, agents,
          { tasks: row.fixed, coordinator: row.fixed }).coordinatorAiStack
      : common && !rule.coordinator ? active?.rows ?? row.rows : row.rows;
  const visible = activeStackRows(rows, agents);
  const showInherited = !local && !common && (rule.project || inherited || row.order.cleared);
  const candidates = showInherited ? inherited?.rows ?? [] : [];
  const models = candidates.map(candidate => candidateModelName(candidate, agents));
  const continuation = table.continuation(rule, active);
  const follows = !!continuation.length && <p className="text-sm text-muted">
    {t('models.continuation', { names: continuation.map(key => t('models.quotedName', { name: orderSource(key) })).join(' → ') })}
    {shared?.order.prefix.length && shared.rows.length ? <span className="block">{summary(shared.rows)}</span> : null}
  </p>;
  const clear = () => change({ ...(draftOf(rule, row.base, null)), order: clearedOrder });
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
    <div className="grid min-w-0 gap-2" data-rule={id(rule)}>
      {row.base?.expiry === 'expired' && <div className="text-sm text-muted">{t('models.expired')}</div>}
      {row.base?.reviewTarget && <div className="text-sm text-warn">{t('models.missingTarget')}</div>}
      {showInherited ? (
        <>
          {!!candidates.length && (
            <ol className="list-none border-b border-line p-0 text-sm">
              {candidates.map((candidate, index) => (
                <li className="flex items-center gap-3 border-t border-line py-2" key={candidate.id}>
                  <span className="shrink-0 text-muted">
                    {index ? t('agentSettings.aiStack.fallback', { n: index }) : t('agentSettings.aiStack.first')}
                  </span>
                  <AgentLabel agent={candidate.agent} label={modelLabel(models[index]!.full, models)} />
                </li>
              ))}
            </ol>
          )}
          {follows}
          <div>
            <Button variant="outline" onClick={copy}>
              {t('models.override')}
            </Button>
          </div>
          {!!row.base?.latestVersion && (
            <details className="group/model-details text-sm">
              <ModelDisclosureSummary>{t('models.history')}</ModelDisclosureSummary>
              <History row={row} context={context} />
            </details>
          )}
        </>
      ) : (
        <>
          <AiStack
            title={t('models.order')}
            kind={kind}
            rows={visible}
            agents={agents}
            onChange={(next) => change({ ...row, rows: pinStackOrder(next, rows, agents) })}
          />
          {follows}
          {rows.length > visible.length && (
            <span className="text-sm text-muted">
              {t('models.disabled', {
                names: rows
                  .filter((r) => !visible.includes(r))
                  .map((r) => r.agent)
                  .join(', '),
              })}
            </span>
          )}
          <label className="flex w-fit items-center gap-2 text-sm narrow:min-h-11">
            <Switch size="sm" checked={row.fixed} onCheckedChange={(fixed) => change({
              ...row,
              fixed,
              rows: fixed ? pinRows(rows) : row.rows,
            })} />
            {t('models.fixedHint')}
          </label>
          {row.fixed && !visible.length && (
            <FieldError className="mt-0">{t('models.unavailable')}</FieldError>
          )}
          {!common && local && (
            <div>
              <Button variant="outline" onClick={clear}>
                {inherited && inherited.key.project !== rule.project
                  ? t('models.revert', { name: name(inherited.key.project) })
                  : t('models.clear')}
              </Button>
            </div>
          )}
          <Advanced row={row} context={context} />
        </>
      )}
    </div>
  );
}
