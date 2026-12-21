import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  modelRuleKeySchema,
  modelRuleReferenceSchema,
  modelRulesReadResultSchema,
  type ModelOrderKey,
  type ModelRuleKey,
} from '@alpacawork/contract';
import { commandRoute } from '@alpacawork/contract/command-path';
import { api } from '@/data/resources';
import { ApiError } from '@/data/client';
import {
  useProjects,
  useServerSettings,
  useSaveModelRoots,
  useWorkspaceInfo,
  useWriteDisabled,
  type RootSettingsEdit,
  type RootSettingsResult,
} from '@/data/queries';
import { intentKey, useWriteIntent } from '@/data/write-intent';
import { Button } from '@/components/ui/button';
import { Caret } from '@/components/ui/caret';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { PendingRegion } from '@/components/ui/loadable';
import { SettingsActions } from '@/components/settings/SettingsActions';
import { useSettingsDraft } from './settings-leave';
import { readServerAgents } from './server-agent-draft';
import { ChangeReasonField, changeReasonText } from '@/components/settings/ChangeReasonField';
import { Advanced, Description, ModelRuleEditor, summary, type EditorContext } from './ModelRuleEditor';
import {
  clearedOrder,
  draftOf,
  id,
  issue,
  modelTable,
  orderKey,
  parseModelSaveRefusal,
  serialize,
  type Draft,
  type ModelSaveRefusal,
  type OrderDraft,
  type Scope,
} from './model-draft';
import type { StackKind } from './AiStack';

type Target = ModelOrderKey['target'];
type Editor = NonNullable<ReturnType<typeof modelRulesReadResultSchema.parse>['editor']>;
type SaveFailure =
  | { kind: 'message'; text: string }
  | { kind: 'blocked' }
  | { kind: 'refusal'; refusal: ModelSaveRefusal; fallbackKey?: ModelRuleKey };
const sectionOf = (key: ModelRuleKey) => (key.kind === 'order' && key.work ? JSON.stringify([key.work]) : id(key));
const same = (a: Target, b: Target) => JSON.stringify(a) === JSON.stringify(b);

function refusalDestination(refusal: ModelSaveRefusal, fallbackKey?: ModelRuleKey): { key: ModelRuleKey; field?: string } | undefined {
  if (refusal.kind === 'work_in_use') {
    return refusal.reference.kind === 'policy'
      ? { key: orderKey(refusal.reference.project, 'make', refusal.work), field: 'description' }
      : { key: refusal.reference, field: 'rule' };
  }
  const key = refusal.key ?? fallbackKey;
  return key ? { key } : undefined;
}

function WorkEditor({
  work,
  context,
  editor,
  target,
  targetLabel,
  select,
  preview,
}: {
  preview: (key: ModelOrderKey) => string;
  work: string;
  context: EditorContext;
  editor: Editor;
  target: Target;
  targetLabel: (value: Target) => string;
  select: (target: Target) => void;
}) {
  const { t } = useTranslation('panels');
  const { table, change, scopes, name } = context;
  const scope = scopes[0] ?? null;
  const [policy, ...parents] = table.policies;
  const descriptions = policy!.policy.descriptions ?? [];
  const local = descriptions.find((entry) => entry.work === work);
  const parent = parents.find((row) => row.policy.descriptions?.some((entry) => entry.work === work));
  const inherited = parent?.policy.descriptions?.find((entry) => entry.work === work);
  const update = (text?: string) =>
    change({
      ...policy!,
      policy: {
        ...policy!.policy,
        descriptions: [...descriptions.filter((entry) => entry.work !== work), ...(text === undefined ? [] : [{ work, text }])],
      },
    });
  const ownWork = policy!.policy.works.includes(work) && !parents.some((row) => row.policy.works.includes(work));
  const orders = table.orders.filter((row) => row.key.kind === 'order' && row.key.work === work);
  const review = (target: Target) => orderKey(scope, 'review', work, target);
  const targets = new Map<string, Target>();
  for (const { key } of orders)
    if (key.kind === 'order' && key.role === 'review' && key.target) targets.set(JSON.stringify(key.target), key.target);
  if (target) targets.set(JSON.stringify(target), target);
  const sorted = [null, ...[...targets.values()].sort((a, b) => a!.folder.localeCompare(b!.folder) || b!.kind.localeCompare(a!.kind))];
  return (
    <>
      <Description value={local?.text ?? inherited?.text ?? ''} update={update} />
      {local && scope && (
        <Button variant="ref" onClick={() => update()}>
          {t('models.resetDescription')}
        </Button>
      )}
      <h4 className="font-semibold">{t('models.make')}</h4>
      <ModelRuleEditor rule={orderKey(scope, 'make', work)} context={context} />
      <h4 className="font-semibold">{t('models.review')}</h4>
      <div className="grid min-w-0 gap-1 rounded-lg bg-bg p-2 text-sm">
        <span className="text-muted">{t('models.specific')}</span>
        <NativeSelect
          className="my-1 w-full min-w-0"
          value=""
          aria-label={t('models.addTarget')}
          onChange={(event) => select(editor.targets[Number(event.target.value)]!.target)}
        >
          <option value="" disabled>
            {t('models.addTarget')}
          </option>
          {editor.targets.map(({ target: item }, i) => (
            <option key={i} value={i}>
              {targetLabel(item)}
            </option>
          ))}
        </NativeSelect>
        {sorted.map((item) => {
          const found = table.resolve(review(item));
          return (
            <button
              key={JSON.stringify(item)}
              aria-pressed={same(item, target)}
              onClick={() => select(item)}
              className="flex min-w-0 cursor-pointer flex-wrap items-center justify-between gap-1 rounded px-2 py-2 text-start wrap-anywhere hover:bg-hover aria-pressed:bg-line"
            >
              <span>
                {item && '└ '}
                {targetLabel(item)}
              </span>
              <span className="ms-auto text-end">
                {table.isDraft(review(item)) && t('models.draft') + ' · '}
                {preview(review(item))}
                {found && (
                  <span className="ms-2 text-xs text-muted">
                    {scope && found.key.project === scope ? t('models.local') : name(found.key.project)}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      <strong className="text-sm">{targetLabel(target)}</strong>
      <ModelRuleEditor key={id(review(target))} rule={review(target)} context={context} />
      {orders.map(
        ({ key }) =>
          key.kind === 'order' &&
          key.role !== 'review' &&
          (key.role !== 'make' || key.target) &&
          key.project === scope && (
            <div key={id(key)}>
              <strong>
                {t('models.' + (key.role === '*' ? 'any' : key.role))} · {targetLabel(key.target)}
              </strong>
              <ModelRuleEditor rule={key} context={context} />
            </div>
          ),
      )}
      {ownWork && (
        <Button
          variant="quiet"
          onClick={() =>
            change(
              {
                ...policy!,
                policy: {
                  ...policy!.policy,
                  works: policy!.policy.works.filter((w) => w !== work),
                  descriptions: descriptions.filter((entry) => entry.work !== work),
                },
              },
              ...orders
                .filter((row) => row.key.project === scope)
                .map((row) => ({ ...(draftOf(row.key, row.base, null) as OrderDraft), order: clearedOrder })),
            )
          }
        >
          {t('models.deleteWork')}
        </Button>
      )}
    </>
  );
}

export function ModelSettings({ actions, focus, request }: { actions: HTMLElement | null; focus?: StackKind; request?: number }) {
  const { t } = useTranslation('panels');
  const root = useWorkspaceInfo((info) => info.root);
  const projects = useProjects();
  const server = useServerSettings();
  const profiles = useMemo(() => server.data && readServerAgents(server.data.agentsText), [server.data]);
  const agents = profiles?.ok ? profiles.value.agents : [];
  const disabled = useWriteDisabled();
  const [scope, setScope] = useState<Scope>(null);
  const [section, expand] = useState('');
  const [target, select] = useState<Target>(null);
  const [adding, add] = useState(false);
  const [workName, setName] = useState('');
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const [reason, setReason] = useState('');
  const [separate, setSeparate] = useState(false);
  const [reasons, setReasons] = useState(new Map<string, string>());
  const perRow = separate && drafts.size > 1;
  const hasReasons = perRow ? [...drafts.keys()].every((key) => changeReasonText(reasons.get(key) ?? '')) : !!changeReasonText(reason);
  const [attempted, attempt] = useState(false);
  const [failure, fail] = useState<SaveFailure>();
  const [conflict, setConflict] = useState<ModelRuleKey>();
  const [jump, go] = useState<{ key: ModelRuleKey; field?: string }>();
  const top = useRef<HTMLDivElement>(null);
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['model-settings', root, scope],
    staleTime: 0,
    refetchOnWindowFocus: !drafts.size,
    queryFn: ({ signal }) =>
      api.request(
        commandRoute('model/rules/list') + '?' + new URLSearchParams({ editor: 'settings', ...(scope && { project: scope }) }),
        modelRulesReadResultSchema,
        signal,
      ),
  });
  const editor = query.data?.editor;
  useEffect(() => {
    const times = query.data?.rows.flatMap((row) => (row.active?.expiresAt ? [Date.parse(row.active.expiresAt)] : [])) ?? [];
    if (!times.length) return;
    const timer = setTimeout(() => void query.refetch(), Math.min(2147483647, Math.max(1000, Math.min(...times) - Date.now())));
    return () => clearTimeout(timer);
  }, [query.dataUpdatedAt, query.refetch]);
  const scopes: Scope[] = [];
  for (let current = scope; current; current = projects.find((item) => item.id === current)?.parentId ?? null) scopes.push(current);
  scopes.push(null);
  const table = useMemo(() => modelTable(query.data?.rows ?? [], drafts, scopes), [query.data, drafts, scope, projects]);
  const name = (project: Scope) => (project ? (projects.find((item) => item.id === project)?.title ?? project) : t('models.global'));
  const targetLabel = (value: Target) =>
    !value
      ? t('models.all')
      : value.kind === 'folder'
        ? t('models.folder') + ' · ' + value.folder
        : value.check + ' · ' + (editor?.targets.find((entry) => same(entry.target, value))?.text ?? value.folder);
  const rulePlace = (key: ModelRuleKey, work?: string) => {
    if (key.kind === 'policy') {
      return [name(key.project), work, t(work ? 'models.description' : 'models.policy')].filter(Boolean).join(' › ');
    }
    const roleLabel = key.role === '*' ? t(key.project || key.work ? 'models.any' : 'models.default') : t('models.' + key.role);
    return [name(key.project), key.work, roleLabel, key.target ? targetLabel(key.target) : undefined].filter(Boolean).join(' › ');
  };
  const save = useSaveModelRoots();
  const intent = useWriteIntent<RootSettingsEdit, RootSettingsResult>(intentKey(root, 'model-settings', null), (body) => ({
    path: 'model/rules/set',
    response: 'modelRules',
    body,
  }));
  const pending = intent.status === 'pending';
  const uncertain = intent.status === 'unconfirmed';
  const dirty = drafts.size > 0;
  const discard = () => {
    setDrafts(new Map());
    setReason('');
    setSeparate(false);
    setReasons(new Map());
    fail(undefined);
    attempt(false);
    setConflict(undefined);
    if (!uncertain) intent.reset();
  };
  useSettingsDraft({ dirty: dirty || (adding && !!workName), busy: pending, discard });
  const updateDrafts = (next: Map<string, Draft>) => {
    if (!next.size) return discard();
    if (perRow && next.size === 1) {
      setReason(reasons.get([...next.keys()][0]!) ?? '');
      setSeparate(false);
    }
    setReasons(new Map([...reasons].filter(([key]) => next.has(key))));
    setDrafts(next);
  };
  const change = (...changes: Draft[]) => {
    const next = new Map(drafts);
    for (const row of changes) {
      if ('order' in row && row.order.cleared && !row.base?.active) next.delete(id(row.key));
      else {
        const previous = drafts.get(id(row.key));
        next.set(id(row.key), previous?.restore ? { ...row, restore: undefined } : row);
      }
    }
    updateDrafts(next);
    if (!conflict) fail(undefined);
  };
  const context = { table, scopes, agents, name, change, dirty };
  const visit = (key: ModelRuleKey, field?: string) => {
    setScope(key.project);
    expand(sectionOf(key));
    select(key.kind === 'order' && key.role === 'review' ? key.target : null);
    go({ key, field });
  };
  useEffect(() => {
    if (focus) visit(orderKey(null, focus === 'tasks' ? '*' : 'coordinator'), 'heading');
  }, [focus, request]);
  useEffect(() => {
    if (!jump || !editor) return;
    const block = Array.from(top.current?.querySelectorAll<HTMLElement>('[data-rule]') ?? []).find(
      (el) => el.dataset.rule === id(jump.key),
    );
    if (!block) return;
    top.current?.querySelector<HTMLElement>('[aria-pressed=true]')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
    const more = block.querySelector<HTMLDetailsElement>('[data-details]');
    if (more && jump.field !== 'heading' && jump.field !== 'rule' && jump.field !== 'description') more.open = true;
    const field =
      jump.field === 'heading'
        ? block.closest('section')?.querySelector<HTMLElement>('h3')
        : jump.field === 'description'
          ? block.closest('section')?.querySelector<HTMLElement>('textarea')
          : jump.field === 'rule'
            ? block.querySelector<HTMLElement>('button')
            : (block.querySelector<HTMLElement>(
                jump.field === 'expiryError'
                  ? '[data-expiry]'
                  : jump.field === 'reviewerError'
                    ? '[data-reviewer] select, [data-reviewer] button'
                    : jump.field === 'formatError'
                      ? '[data-format]'
                      : jump.field === 'effortError'
                        ? '[data-efforts]'
                        : jump.field === 'policyError'
                          ? '[data-mode]'
                          : '[aria-invalid=true], [data-ai-stack-add]',
              ) ?? block.querySelector('button'));
    (field ?? block).scrollIntoView?.({ block: 'center' });
    field?.focus({ preventScroll: true });
    go(undefined);
  }, [jump, editor]);
  const issues = [...drafts.values()].map((row) => ({ key: row.key, field: issue(row, agents) })).filter((item) => item.field);
  const submit = async () => {
    attempt(true);
    const first = issues[0];
    if (first && !uncertain) return visit(first.key, first.field);
    try {
      const send = (edit: RootSettingsEdit, opId: string, basis?: import('@/data/connection').WriteBasis) =>
        save.mutateAsync({ edit, opId, basis });
      const operation = uncertain
        ? intent.retrySame(send)
        : intent.submit(
            () => ({
              ...(!perRow && { reason: changeReasonText(reason) }),
              changes: [...drafts].map(([key, row]) => ({
                ...serialize(row, agents),
                ...(perRow && { reason: changeReasonText(reasons.get(key) ?? '') }),
              })),
            }),
            send,
          );
      if (!operation) {
        fail({ kind: 'blocked' });
        return;
      }
      await operation;
      discard();
      await client.invalidateQueries({ queryKey: ['model-settings', root] });
    } catch (error) {
      const stale = error instanceof ApiError && modelRuleReferenceSchema.safeParse(error.detail);
      if (stale && stale.success) {
        setConflict(stale.data.key);
        visit(stale.data.key);
        fail({ kind: 'message', text: error.displayMessage });
        return;
      }
      if (error instanceof ApiError) {
        const refusal = parseModelSaveRefusal(error.detail);
        if (refusal) {
          const fallbackKey = drafts.size === 1 ? [...drafts.values()][0]!.key : undefined;
          const destination = refusalDestination(refusal, fallbackKey);
          if (destination) visit(destination.key, destination.field);
          fail({ kind: 'refusal', refusal, fallbackKey });
          return;
        }
        const rejected = modelRuleKeySchema.safeParse((error.detail as { key?: unknown })?.key);
        const key = rejected.success ? rejected.data : drafts.size === 1 ? [...drafts.values()][0]!.key : undefined;
        if (key) visit(key);
        fail({ kind: 'message', text: error.displayMessage });
        return;
      }
      fail({ kind: 'message', text: t('models.formatError') });
    }
  };
  if ((query.isError && !query.data) || (server.isError && !server.data) || (profiles && !profiles.ok))
    return (
      <Button
        onClick={() => {
          void query.refetch();
          void server.refetch();
        }}
      >
        {t('models.retry')}
      </Button>
    );
  if (!editor || !profiles) return <PendingRegion pending shape="settingsAi" />;
  const policy = table.policies[0]!;
  const preview = (key: ModelOrderKey): string => {
    if (table.isDraft(key)) return summary(table.resolve(key)?.rows.slice(0, 1) ?? []) || t('models.default');
    const match = editor.previews.find((entry) => id(entry.key) === id(key));
    if (!match && key.target) {
      const source = table.resolve(key)?.key;
      return preview({ ...key, target: source?.kind === 'order' && !same(source.target, key.target) ? source.target : null });
    }
    const first = match?.first;
    return first ? [first.effective.model || first.agent, first.effective.effort].filter(Boolean).join(' ') : t('models.unavailable');
  };
  const panel = (key: ModelRuleKey, title: string, description: string, caption: string, body: ReactNode, status?: string) => {
    const code = sectionOf(key),
      open = code === section;
    return (
      <section key={code} className="min-w-0 border-b border-line">
        <h3 tabIndex={-1} aria-label={title} className="font-normal">
          <button
            className="flex w-full min-w-0 cursor-pointer font-normal items-center justify-between gap-2 py-3 text-start hover:bg-hover"
            aria-expanded={open}
            onClick={() => {
              expand(open ? '' : code);
              select(null);
            }}
          >
            <span className="min-w-0 wrap-anywhere">
              <strong>{title}</strong> {!open && <span className="text-xs text-muted">{status}</span>}
              {!open && (
                <>
                  <span className="mt-1 block text-sm text-muted">{description}</span>
                  <span className="mt-1 block text-sm">{caption}</span>
                </>
              )}
            </span>
            <Caret open={open} />
          </button>
        </h3>
        {open && <div className="grid min-w-0 gap-3 pb-4">{body}</div>}
      </section>
    );
  };
  const counts = new Map<Scope, number>();
  for (const { key } of drafts.values()) counts.set(key.project, (counts.get(key.project) ?? 0) + 1);
  const replacing = [...drafts.values()].some((row) => row.base?.active && row.base.active.state !== 'normal');
  const invalidName = !workName.trim() || workName.trim() === '*' || table.works.includes(workName.trim());
  const stack = (key: ModelOrderKey, title: string, lead: string) => {
    const value = preview(key);
    return panel(
      key,
      title,
      lead,
      table.isDraft(key)
        ? t('models.draft') + ' · ' + value
        : value === t('models.unavailable')
          ? value
          : t('models.available') + ' · ' + value,
      <ModelRuleEditor rule={key} context={context} />,
    );
  };
  const failureMessage = !failure
    ? ''
    : failure.kind === 'blocked'
      ? t('models.saveBlocked')
      : failure.kind === 'message'
        ? failure.text
        : failure.refusal.kind === 'work_in_use'
          ? t('models.workInUse', { work: failure.refusal.work, place: rulePlace(failure.refusal.reference, failure.refusal.work) })
          : t('models.noLaunchCandidates', {
              place: failure.refusal.key
                ? rulePlace(failure.refusal.key)
                : failure.fallbackKey
                  ? rulePlace(failure.fallbackKey)
                  : name(scope),
            });
  const failureDestination = failure?.kind === 'refusal' ? refusalDestination(failure.refusal, failure.fallbackKey) : undefined;
  return (
    <div ref={top} className="min-w-0 wrap-anywhere">
      <fieldset disabled={pending || uncertain || disabled} className="min-w-0 border-0 p-0">
        <div className="flex max-w-full gap-1 overflow-x-auto rounded-lg bg-bg p-1">
          {[null, ...projects.map((item) => item.id)].map((project) => (
            <Button
              key={project ?? ''}
              variant="quiet"
              aria-pressed={scope === project}
              className="shrink-0 aria-pressed:bg-line"
              onClick={() => {
                setScope(project);
                expand('');
                select(null);
                add(false);
                setName('');
                top.current?.closest('[data-slot=settings-body]')?.scrollTo?.(0, 0);
              }}
            >
              {name(project)}
            </Button>
          ))}
        </div>
        <p className="my-3 text-sm text-muted">{t(scope ? 'models.projectHint' : 'models.globalHint')}</p>
        {!scope ? (
          <>
            <h2 className="border-b border-line py-2 text-sm font-semibold text-muted">{t('models.common')}</h2>
            {stack(orderKey(null, '*'), t('models.default'), t('models.defaultHint'))}
            {stack(orderKey(null, 'coordinator'), t('agentSettings.coordinatorStack.title'), t('models.coordinatorHint'))}
          </>
        ) : (
          <>
            {stack(orderKey(scope, 'owner'), t('models.owner'), t('models.ownerHint'))}
            {table.orders.map(
              ({ key }) =>
                key.kind === 'order' &&
                key.project === scope &&
                key.role !== 'owner' &&
                !key.work &&
                stack(key, t('models.' + (key.role === '*' ? 'any' : key.role)), ''),
            )}
          </>
        )}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-b border-line py-2">
          <h2 className="text-sm font-semibold text-muted">{t('models.works')}</h2>
          <Button variant="outline" onClick={() => add(!adding)}>
            {t('models.add')}
          </Button>
        </div>
        {adding && (
          <form
            className="flex gap-2 py-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (invalidName) return;
              const work = workName.trim();
              change({ ...policy, policy: { ...policy.policy, works: [...policy.policy.works, work] } });
              expand(sectionOf(orderKey(scope, 'make', work)));
              select(null);
              setName('');
              add(false);
            }}
          >
            <Input
              aria-label={t('models.name')}
              placeholder={t('models.name')}
              value={workName}
              maxLength={200}
              onChange={(e) => setName(e.target.value)}
            />
            <Button type="submit" disabled={invalidName}>
              {t('models.add')}
            </Button>
          </form>
        )}
        {table.works.map((work) => {
          const make = orderKey(scope, 'make', work),
            review = orderKey(scope, 'review', work);
          const description =
            table.policies.flatMap((row) => row.policy.descriptions ?? []).find((entry) => entry.work === work)?.text ?? '';
          const orders = table.orders.filter(({ key }) => key.kind === 'order' && key.work === work);
          const local = orders.filter((row) => row.key.project === scope);
          const targets = new Set(
            orders.map(({ key }) => (key.kind === 'order' && key.target ? JSON.stringify(key.target) : '')).filter(Boolean),
          );
          const roles = new Set<string>();
          let localTargets = 0;
          for (const { key } of local) {
            if (key.kind !== 'order') continue;
            if (key.target) localTargets++;
            else roles.add(t('models.' + (key.role === 'review' ? 'all' : key.role === '*' ? 'any' : key.role)));
          }
          const status = [
            table.draftWorks.has(work) && t('models.draft'),
            scope && (local.length
              ? [t('models.local'), ...roles].join(' · ')
              : t('models.inherit', { name: [...new Set(orders.map((row) => name(row.key.project)))].join(' · ') || name(null) })),
            targets.size ? t('models.targets') + ' ' + (scope && localTargets ? localTargets + '/' : '') + targets.size : '',
            local.some((row) => row.state === 'trial') && t('models.trial'),
          ]
            .filter(Boolean)
            .join(' · ');
          return panel(
            make,
            work,
            description,
            t('models.make') +
              ' ' +
              preview(make) +
              '　/　' +
              t('models.review') +
              ' ' +
              preview(review),
            <WorkEditor preview={preview} work={work} context={context} editor={editor} target={target} targetLabel={targetLabel} select={select} />,
            status,
          );
        })}
        {panel(
          policy.key,
          t('models.policy'),
          t('models.efforts'),
          '',
          <div data-rule={id(policy.key)}>
            <Advanced context={context} row={policy} />
          </div>,
        )}
      </fieldset>
      {actions &&
        createPortal(
          <>
            {dirty && (
              <div className="mb-2 grid max-h-[30dvh] gap-2 overflow-y-auto wrap-anywhere">
                {drafts.size > 1 && (
                  <label className="mb-2 flex items-center gap-2 text-sm">
                    <input type="checkbox" disabled={pending || uncertain} checked={separate}
                      onChange={(event) => setSeparate(event.target.checked)} />
                    {t('models.separateReasons')}
                  </label>
                )}
                {perRow ? [...drafts].map(([key, row]) => (
                  <ChangeReasonField key={key} label={rulePlace(row.key)} value={reasons.get(key) ?? ''}
                    disabled={pending || uncertain} onChange={(value) => setReasons(new Map(reasons).set(key, value))} />
                )) : <ChangeReasonField value={reason} onChange={setReason} disabled={pending || uncertain} />}
              </div>
            )}
            {replacing && <span className="text-sm text-warn">{t('models.replacing')}</span>}
            <SettingsActions
              status={
                dirty
                  ? t('settings.status.dirtyIn', { places: [...counts].map(([project, count]) => name(project) + ' ' + count).join(' · ') })
                  : t('settings.status.saved')
              }
              issues={
                (failureMessage || (attempted && issues.length > 0)) && (
                  <FieldError className="mt-0">
                    {failureMessage} {t('models.kept')}
                    {conflict && (
                      <Button
                        variant="ref"
                        className="ms-1.5"
                        onClick={async () => {
                          const latest = await query.refetch();
                          if (!latest.isSuccess) return;
                          const next = new Map(drafts);
                          next.delete(id(conflict));
                          updateDrafts(next);
                          setConflict(undefined);
                          fail(undefined);
                        }}
                      >
                        {t('models.reloadRow')}
                      </Button>
                    )}
                    {!conflict && failureDestination && (
                      <Button variant="ref" className="ms-1.5" onClick={() => visit(failureDestination.key, failureDestination.field)}>
                        {t('agentSettings.aiStack.showRow')}
                      </Button>
                    )}
                    {attempted &&
                      issues.map(({ key, field }) => (
                        <div key={id(key)}>
                          {rulePlace(key)} · {t('models.' + field)}
                          <Button variant="ref" className="ms-1.5" onClick={() => visit(key, field)}>
                            {t('agentSettings.aiStack.showRow')}
                          </Button>
                        </div>
                      ))}
                  </FieldError>
                )
              }
            >
              <Button variant="outline" disabled={!dirty || pending || uncertain} onClick={discard}>
                {t('settings.discard')}
              </Button>
              <Button disabled={disabled || pending || (!uncertain && (!dirty || !hasReasons || !!conflict))} onClick={submit}>
                {t(uncertain ? 'settings.server.checkSave' : 'settings.server.save')}
              </Button>
            </SettingsActions>
          </>,
          actions,
        )}
    </div>
  );
}
