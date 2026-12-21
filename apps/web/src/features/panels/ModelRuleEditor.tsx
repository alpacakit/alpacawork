import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { modelOrderKey, modelRulesReadResultSchema, type ModelOrderKey, type ModelRuleState } from '@alpacawork/contract';
import { commandRoute } from '@alpacawork/contract/command-path';
import { api } from '@/data/resources';
import { useWorkspaceInfo } from '@/data/queries';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { NativeSelect } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { AiStack } from './AiStack';
import { activeStackRows, pinStackOrder, syncAiStacks, type StackRowDraft } from './ai-stack-draft';
import type { AgentDraft } from './agent-settings-draft';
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
  agents: AgentDraft[];
  change: (...rows: Draft[]) => void;
  dirty: boolean;
};
export const summary = (rows: StackRowDraft[]) =>
  rows.map((row) => [row.values.model || row.agent, row.values.effort, row.values.fast].filter(Boolean).join(' ')).join(' → ');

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

function History({ row, context }: { row: OrderDraft; context: EditorContext }) {
  const { t } = useTranslation('panels');
  const { t: changes } = useTranslation('changes');
  const root = useWorkspaceInfo((info) => info.root);
  const key = id(row.key);
  const history = useQuery({
    queryKey: ['model-history', root, key, row.base?.latestVersion],
    queryFn: ({ signal }) =>
      api.request(commandRoute('model/rules/get') + '?' + new URLSearchParams({ key, history: 'all' }), modelRulesReadResultSchema, signal),
  });
  return (
    <div className="grid gap-1">
      <strong>{t('models.history')}</strong>
      {history.isError && (
        <Button variant="ref" onClick={() => history.refetch()}>
          {t('models.retry')}
        </Button>
      )}
      {history.data?.history?.map((version) => {
        const current =
          version.id === row.base?.activeVersion ||
          (!row.base?.active && 'cleared' in version.content && version.version === row.base?.latestVersion);
        const snap = fromVersion(row.key, row.base, version);
        return (
          <div key={version.id} className="border-t border-line py-2 text-sm wrap-anywhere">
            <div>
              v{version.version} · {new Date(version.createdAt).toLocaleString()} · {t('models.' + version.origin)}
              {current && ' · ' + t('models.current')}
            </div>
            <div className="whitespace-pre-wrap">
              {version.reason.status === 'recorded' ? version.reason.text :
                changes(version.reason.status === 'restricted' ? 'detail.reasonRestricted' : 'detail.reasonEmpty')}
            </div>
            <div className="text-muted">
              {snap.order.cleared ? t('models.cleared') : summary(snap.rows) + (snap.fixed ? ' · ' + t('models.fixed') : '')}
            </div>
            {!current && (
              <Button variant="ref" disabled={context.dirty} onClick={() => context.change(snap)}>
                {t('models.restore')}
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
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
    <details className="min-w-0 text-sm" data-details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer py-2 text-muted">
        {t('models.advanced')}
        {row.state !== 'normal' && ' · ' + t('models.' + row.state)}
      </summary>
      <div className="grid min-w-0 gap-3 py-2">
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
        {open && !!base?.latestVersion && <History row={row} context={context} />}
      </div>
    </details>
  );
}

export function ModelRuleEditor({ rule, context }: { rule: ModelOrderKey; context: EditorContext }) {
  const { t } = useTranslation('panels');
  const { table, agents, change, name } = context;
  const row = table.read(rule);
  const active = table.resolve(rule);
  const local = active && id(active.key) === id(rule);
  const inherited = local ? table.resolve(rule, context.scopes, true) : active;
  const kind = rule.coordinator ? 'coordinator' : 'tasks';
  const common = rootOrder(rule);
  const shared = kind === 'coordinator' ? table.resolve(modelOrderKey(null)) : undefined;
  const rows =
    common && !shared?.rows.length && !shared?.fixed
      ? syncAiStacks({ aiStack: row.rows, coordinatorAiStack: row.rows }, agents, { tasks: row.fixed, coordinator: row.fixed })[
          kind === 'tasks' ? 'aiStack' : 'coordinatorAiStack'
        ]
      : row.rows;
  const visible = activeStackRows(rows, agents);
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
      order: { ...source.order, preferTo: [] },
    });
  };
  return (
    <div className="grid min-w-0 gap-2" data-rule={id(rule)}>
      {row.base?.expiry === 'expired' && <div className="text-sm text-muted">{t('models.expired')}</div>}
      {row.base?.reviewTarget && <div className="text-sm text-warn">{t('models.missingTarget')}</div>}
      {!common && local && (
        <div>
          <Button variant="outline" onClick={clear}>
            {inherited && inherited.key.project !== rule.project
              ? t('models.revert', { name: name(inherited.key.project) })
              : t('models.clear')}
          </Button>
        </div>
      )}
      {!local && !common && (rule.project || inherited || row.order.cleared) ? (
        <>
          <div className="text-sm text-muted">
            {inherited ? t('models.inherit', { name: name(inherited.key.project) }) : t('models.default')}
          </div>
          {inherited?.rows.map((candidate, index) => (
            <div className="flex gap-3 border-b border-line py-1 text-sm" key={candidate.id}>
              <span className="shrink-0 text-muted">
                {index ? t('agentSettings.aiStack.fallback', { n: index }) : t('agentSettings.aiStack.first')}
              </span>
              {candidate.agent} · {summary([candidate])}
            </div>
          ))}
          <div>
            <Button variant="outline" onClick={copy}>
              {t('models.override')}
            </Button>
          </div>
          {!!row.base?.latestVersion && (
            <details>
              <summary className="cursor-pointer text-sm">{t('models.history')}</summary>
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
          {shared && !row.fixed && shared.rows.length > 0 && (
            <div className="text-sm text-muted">
              {t('models.default')} · {summary(shared.rows)}
            </div>
          )}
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
          <label className="text-sm">
            <input type="checkbox" checked={row.fixed} onChange={(event) => change({
              ...row,
              fixed: event.target.checked,
              rows: event.target.checked ? rows.map(({ automatic: _, ...candidate }) => candidate) : row.rows,
            })} />{' '}
            {t('models.fixedHint')}
          </label>
          {row.fixed && !visible.length && (
            <FieldError className="mt-0">{t('models.unavailable')}</FieldError>
          )}
          <Advanced row={row} context={context} />
        </>
      )}
    </div>
  );
}
