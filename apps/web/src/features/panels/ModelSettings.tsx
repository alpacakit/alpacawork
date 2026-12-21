import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  modelOrderKey,
  modelRowNameSchema,
  modelRuleKeySchema,
  modelRuleReferenceSchema,
  modelRowAllocationConflictSchema,
  modelRuleRowSchema,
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
import { DisclosureChevron } from '@/components/ui/disclosure';
import { Icon } from '@/components/ui/icon';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { PendingRegion } from '@/components/ui/loadable';
import { Tag } from '@/components/ui/tag';
import { SettingsActions } from '@/components/settings/SettingsActions';
import { AgentLabel } from '@/features/people/AgentLabel';
import { agentModelName, modelLabel, type ModelLabel } from '@/domain/agent-label';
import { useSettingsDraft } from './settings-leave';
import { readServerAgents } from './server-agent-draft';
import { ChangeReasonField, changeReasonText } from '@/components/settings/ChangeReasonField';
import { candidateModelName, Description, ModelRuleEditor, RowHistory } from './ModelRuleEditor';
import {
  id,
  issue,
  removeNewWork,
  renumberNewWork,
  modelTable,
  parseModelSaveRefusal,
  serialize,
  type Draft,
  type ModelSaveRefusal,
  type RowDraft,
  type Scope,
} from './model-draft';
import type { StackKind } from './AiStack';
import { activeStackRows } from './ai-stack-draft';

type Target = ModelOrderKey['target'];
type CheckTarget = Extract<Target, { kind: 'check' }>;
type FolderTarget = Extract<Target, { kind: 'folder' }>;
type Editor = NonNullable<ReturnType<typeof modelRulesReadResultSchema.parse>['editor']>;
type SaveFailure =
  | { kind: 'message'; text: string }
  | { kind: 'blocked' }
  | { kind: 'allocation' }
  | { kind: 'refusal'; refusal: ModelSaveRefusal; fallbackKey?: ModelRuleKey };
const sectionOf = (key: ModelRuleKey) => (key.work ? JSON.stringify([key.work]) : id(key));
const same = (a: Target, b: Target) => JSON.stringify(a) === JSON.stringify(b);

function refusalDestination(refusal: ModelSaveRefusal, fallbackKey?: ModelRuleKey): { key: ModelRuleKey; field?: string } | undefined {
  if (refusal.kind === 'work_in_use') {
    const reference = refusal.children?.[0] ?? refusal.checks?.[0] ?? refusal.overrides?.[0] ?? refusal.orders?.[0];
    return reference ? { key: reference, field: 'rule' } : undefined;
  }
  const key = refusal.key ?? fallbackKey;
  return key ? { key } : undefined;
}

function ModelRowNameField({ value, onChange, duplicate, autoFocus }: {
  value: string; onChange: (value: string) => void; duplicate: boolean; autoFocus?: boolean;
}) {
  const { t } = useTranslation('panels');
  const input = useId();
  const error = `${input}-error`;
  return <div className="grid min-w-32 flex-1 gap-1">
    <label htmlFor={input} className="text-sm text-muted">{t('models.name')}</label>
    <Input id={input} autoFocus={autoFocus} maxLength={200} value={value}
      aria-invalid={duplicate || undefined} aria-describedby={duplicate ? error : undefined}
      onChange={event => onChange(event.target.value)} />
    {duplicate && <FieldError id={error}>{t('models.duplicateName')}</FieldError>}
  </div>;
}

function ModelRow({ title, description, order, toggle, tag, status, edit, children }: {
  title: string;
  description?: string;
  order: ReactNode;
  toggle?: ReactNode;
  tag?: string;
  status?: string;
  edit?: { label: string; open: boolean; toggle: () => void };
  children?: ReactNode;
}) {
  const label = <>
    <span className="flex flex-wrap items-baseline gap-x-1.5 font-semibold">
      <span className="inline-flex min-w-0 max-w-full items-start gap-1.5">
        <span className="min-w-0 wrap-anywhere">{title}</span>
        {edit && <Icon name="edit" className="size-4 flex-none text-muted" />}
      </span>
      {tag && <Tag className="max-w-full whitespace-normal">{tag}</Tag>}
    </span>
    {description && <span className="mt-1 block text-sm font-normal text-muted">{description}</span>}
    {status && <span className="block text-xs font-normal text-muted">{status}</span>}
  </>;
  return (
    <section className="min-w-0">
      <div className="relative grid min-w-0 items-start grid-cols-[minmax(0,1fr)_min(var(--model-value-width),100%)] py-1 @sm/model-table:gap-x-2">
        {toggle && <div className="absolute end-full top-1 w-(--model-tree-step)">{toggle}</div>}
        <h3 tabIndex={-1} className="col-span-2 min-w-0 @sm/model-table:col-span-1" aria-label={tag ? undefined : title}>
          {edit
            ? <button type="button" className="w-full cursor-pointer rounded-sm px-2 py-2 text-start font-normal enabled:hover:bg-hover narrow:min-h-11"
                aria-label={edit.label} aria-expanded={edit.open} onClick={edit.toggle}>{label}</button>
            : <span className="block px-2 py-2">{label}</span>}
        </h3>
        {order}
      </div>
      {children && <div className="grid min-w-0 gap-3 ps-2 pb-3">{children}</div>}
    </section>
  );
}

function ModelChildren({ children, id, hidden }: { children: ReactNode; id?: string; hidden?: boolean }) {
  return <ul id={id} hidden={hidden} className="relative list-none divide-y divide-line border-t border-line p-0 ps-(--model-tree-step) before:pointer-events-none before:absolute before:inset-y-0 before:start-0 before:border-s before:border-line">
    {children}
  </ul>;
}

function ModelOrderButton({ label, open, onClick, preview, inherited, notes }: {
  label: string;
  open: boolean;
  onClick: () => void;
  preview?: { agent: string; model: ModelLabel };
  inherited?: string;
  notes: { text: string; warning?: boolean }[];
}) {
  const { t } = useTranslation('panels');
  const description = useId();
  return (
    <button type="button"
      className="col-start-2 flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-2 text-start enabled:hover:bg-hover narrow:min-h-11"
      aria-label={label} aria-describedby={description} aria-expanded={open} onClick={onClick}>
      <span id={description} className="grid min-w-0 gap-0.5">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
          {preview ? <AgentLabel agent={preview.agent} label={preview.model} wrap /> : t('models.unavailable')}
          {inherited && <Tag className="max-w-full whitespace-normal">{inherited}</Tag>}
        </span>
        {!!notes.length && <span className="text-xs text-muted wrap-anywhere @xl/model-table:truncate">
          {notes.map(({ text, warning }, index) => (
            <span key={text} className={warning ? 'text-warn' : undefined}>{index > 0 && ' · '}{text}</span>
          ))}
        </span>}
      </span>
      <DisclosureChevron open={open} />
    </button>
  );
}

export function ModelSettings({ actions, focus, request }: { actions: HTMLElement | null; focus?: StackKind; request?: number }) {
  const { t, i18n } = useTranslation('panels');
  const root = useWorkspaceInfo((info) => info.root);
  const projects = useProjects();
  const server = useServerSettings();
  const profiles = useMemo(() => server.data && readServerAgents(server.data.agentsText), [server.data]);
  const agents = profiles?.ok ? profiles.value.agents : [];
  const disabled = useWriteDisabled();
  const [scope, setScope] = useState<Scope>(null);
  const [section, expand] = useState('');
  const [target, select] = useState<Target>(null);
  const [adding, add] = useState<{ parent: string | null } | null>(null);
  const [filter, setFilter] = useState('');
  const [folded, fold] = useState(new Set<string>());
  const [definitionOpen, showDefinition] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  const [workName, setName] = useState('');
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const [reason, setReason] = useState('');
  const [separate, setSeparate] = useState(false);
  const [reasons, setReasons] = useState(new Map<string, string>());
  const perRow = separate && drafts.size > 1;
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
  const deleted = useQuery({
    queryKey: ['model-settings', root, scope, 'deleted'],
    enabled: showDeleted,
    queryFn: ({ signal }) => api.request(
      commandRoute('model/rules/list') + '?' + new URLSearchParams({ deleted: 'true', ...(scope && { project: scope }) }),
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
  const table = useMemo(() => modelTable(query.data?.rows ?? [], drafts, scopes, agents), [query.data, drafts, scope, projects, agents]);
  const name = (project: Scope) => (project ? (projects.find((item) => item.id === project)?.title ?? project) : t('models.global'));
  const orderTargetName = (value: NonNullable<Target>) => value.kind === 'folder' ? value.folder : value.check;
  const checkText = (value: CheckTarget) => editor?.targets.find(entry => same(entry.target, value))?.text;
  const quote = (value: string) => t('models.quotedName', { name: value });
  const rulePlace = (key: ModelRuleKey) => {
    const label = key.work ? table.path(key.work) : key.kind === 'order' && key.coordinator
      ? t('agentSettings.coordinatorStack.title') : t('models.default');
    return [name(key.project), label, key.kind === 'order' && key.target ? orderTargetName(key.target) : undefined]
      .filter(Boolean).join(' › ');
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
    add(null);
    setName('');
    if (!uncertain) intent.reset();
  };
  useSettingsDraft({ dirty: dirty || (!!adding && !!workName), busy: pending, discard });
  const updateDrafts = (next: Map<string, Draft>, draftReasons = reasons) => {
    if (!next.size) return discard();
    if (perRow && next.size === 1) {
      setReason(draftReasons.get([...next.keys()][0]!) ?? '');
      setSeparate(false);
    }
    setReasons(new Map([...draftReasons].filter(([key]) => next.has(key))));
    setDrafts(next);
  };
  const change = (...changes: Draft[]) => {
    const next = new Map(drafts);
    for (const row of changes) {
      if ('order' in row && row.order.cleared && !row.base?.active) next.delete(id(row.key));
      else if ('definition' in row && !row.restore && row.base?.active &&
        JSON.stringify(row.definition) === JSON.stringify(modelRuleRowSchema.parse(row.base.active.content))) next.delete(id(row.key));
      else {
        const prior = drafts.get(id(row.key));
        next.set(id(row.key), 'order' in row && prior?.restore ? { ...row, restore: undefined } : row);
      }
    }
    updateDrafts(next);
    if (!conflict) fail(undefined);
  };
  const orderSource = (key: ModelOrderKey) => key.target ? orderTargetName(key.target)
    : key.work ? table.definition(key.work)?.definition.name ?? key.work : t('models.default');
  const context = { table, scopes, agents, name, orderSource, change, dirty };
  const openOrder = (key: ModelOrderKey) => {
    expand(section === sectionOf(key) && same(target, key.target) && !definitionOpen ? '' : sectionOf(key));
    select(key.target);
    showDefinition(false);
  };
  const visit = (key: ModelRuleKey, field?: string) => {
    setScope(key.project);
    expand(sectionOf(key));
    select(key.kind === 'order' ? key.target : null);
    showDefinition(key.kind === 'row');
    setFilter('');
    fold(new Set());
    setShowDeleted(false);
    go({ key, field });
  };
  useEffect(() => {
    if (focus) visit(modelOrderKey(null, null, null, focus === 'coordinator'), 'heading');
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
      jump.key.kind === 'row'
        ? block.querySelector<HTMLElement>('input:not(:disabled)')
        : jump.field === 'heading'
        ? block.closest('section')?.querySelector<HTMLElement>('h3')
        : jump.field === 'description'
          ? block.querySelector<HTMLElement>('textarea')
          : jump.field === 'rule'
            ? block.querySelector<HTMLElement>('button')
            : (block.querySelector<HTMLElement>(
                jump.field === 'expiryError'
                  ? '[data-expiry]'
                  : jump.field === 'reviewerError'
                    ? '[data-reviewer] select, [data-reviewer] button'
                    : jump.field === 'formatError'
                      ? '[data-format]'
                      : '[aria-invalid=true], [data-ai-stack-add]',
              ) ?? block.querySelector('button'));
    (field ?? block).scrollIntoView?.({ block: 'center' });
    field?.focus({ preventScroll: true });
    go(undefined);
  }, [jump, editor]);
  const duplicateName = (row: RowDraft) => row.key.project === scope && !row.definition.deleted &&
    table.hasSiblingName(row.definition.parent, row.definition.name, row.key.work);
  const issues = [...drafts.values()].map(row => ({
    key: row.key, field: 'definition' in row && duplicateName(row) ? 'duplicateName' : issue(row, agents),
  })).filter(item => item.field);
  const submit = async () => {
    attempt(true);
    const first = issues[0];
    if (first && !uncertain) return visit(first.key, first.field);
    try {
      const send = async (edit: RootSettingsEdit, opId: string, basis?: import('@/data/connection').WriteBasis) => {
        const result = await save.mutateAsync({ edit, opId, basis });
        // Keep the form locked until it can edit the newly saved versions.
        await client.invalidateQueries({ queryKey: ['model-settings', root] });
        return result;
      };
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
    } catch (error) {
      if (error instanceof ApiError && modelRowAllocationConflictSchema.safeParse(error.detail).success) {
        fail({ kind: 'allocation' });
        return;
      }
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
  const preview = (key: ModelOrderKey): { agent: string; model: ModelLabel } | undefined => {
    const resolved = table.resolve(key);
    if (table.isDraft(key) || resolved && table.isDraft(resolved.key)) {
      const first = resolved && activeStackRows(resolved.rows, agents)[0];
      if (first) {
        const model = candidateModelName(first, agents);
        return { agent: first.agent, model: modelLabel(model.full, [model]) };
      }
    }
    const match = editor.previews.find((entry) => id(entry.key) === id(key));
    if (!match && (key.target || key.work)) {
      const lower = resolved && (resolved.key.work !== key.work || !same(resolved.key.target, key.target))
        ? modelOrderKey(key.project, resolved.key.work, resolved.key.target) : modelOrderKey(key.project, key.target ? key.work : null);
      return preview(lower);
    }
    if (!match?.first) return;
    const { agent, effective } = match.first;
    const model = effective.model || agent;
    const named = effective.effort ? agentModelName(model, effective.effort, agent) : { model, full: model };
    return { agent, model: modelLabel(named.full, [named]) };
  };
  const orderButton = (key: ModelOrderKey, title: string) => {
    const current = table.resolve(key);
    const status = table.isDraft(key) ? t('models.draft')
      : scope && current && id(current.key) === id(key) ? t('models.local')
      : undefined;
    const inherited = current && id(current.key) !== id(key)
      ? current.key.work === key.work && same(current.key.target, key.target)
        ? current.key.project ? t('models.inheritScope', { name: name(current.key.project) }) : t('models.inheritGlobal')
        : t('models.inherit', { name: orderSource(current.key) })
      : undefined;
    const unavailable = current?.base?.unavailable.length;
    const deadline = current?.state !== 'normal' && current?.until
      ? t('models.endsOn', { date: new Date(current.until).toLocaleDateString() }) : undefined;
    const fallback = current && activeStackRows(current.rows, agents).slice(1)
      .map(candidate => candidate.values.model || candidate.agent).join(' → ');
    const notes = [
      ...(status ? [{ text: status }] : []),
      ...(unavailable ? [{ text: t('models.unavailableCandidates', { count: unavailable }), warning: true }] : []),
      ...(current?.fixed ? [{ text: t('models.fixed') }] : []),
      ...(deadline ? [{ text: deadline }] : []),
      ...(fallback ? [{ text: t('models.fallbackModels', { models: fallback }) }] : []),
    ];
    return <ModelOrderButton preview={preview(key)} inherited={inherited} notes={notes} label={t('models.editOrder', { name: title })}
      open={section === sectionOf(key) && !definitionOpen && same(target, key.target)} onClick={() => openOrder(key)} />;
  };
  const stack = (key: ModelOrderKey, title: string, description: string) => {
    const open = section === sectionOf(key);
    return (
      <div className="min-w-0 border-b border-line">
        <ModelRow title={title} description={description} order={orderButton(key, title)}>
          {open && <ModelRuleEditor rule={key} context={context} />}
        </ModelRow>
      </div>
    );
  };
  const counts = new Map<Scope, number>();
  for (const { key } of drafts.values()) counts.set(key.project, (counts.get(key.project) ?? 0) + 1);
  const replacing = [...drafts.values()].some((row) => row.base?.active && row.base.active.state !== 'normal');
  const queryText = filter.trim().toLocaleLowerCase();
  const byParent = new Map<string | null, RowDraft[]>();
  for (const row of table.works) {
    const parent = row.definition.parent;
    const siblings = byParent.get(parent) ?? [];
    siblings.push(row);
    byParent.set(parent, siblings);
  }
  const matches = (row: RowDraft) => [row.definition.name, row.definition.description]
    .some(value => value.toLocaleLowerCase().includes(queryText));
  const topRows = (byParent.get(null) ?? []).filter(row => matches(row) || byParent.get(row.key.work)?.some(matches));
  const startRow = (parent: string | null) => {
    setFilter('');
    if (parent) fold(new Set([...folded].filter(work => work !== parent)));
    add({ parent });
    setName('');
  };
  const undoNewRow = (work: string) => {
    const result = removeNewWork(drafts, reasons, work, editor.nextWork);
    updateDrafts(result.drafts, result.reasons);
    expand('');
    add(null);
  };
  const addRow = (parent: string | null) => {
    const duplicate = table.hasSiblingName(parent, workName);
    const invalidName = duplicate || !modelRowNameSchema.safeParse(workName).success;
    return (
      <form className="flex min-w-0 flex-wrap items-end gap-2 py-2" onSubmit={(event) => {
        event.preventDefault();
        if (invalidName) return;
        const next = Number(editor.nextWork.slice(1)) +
          [...drafts.values()].filter(row => 'definition' in row && !row.base).length;
        const key = { kind: 'row', project: scope, work: `W${next}` } as const;
        change({ key, definition: { name: workName.trim(), description: '', parent, deleted: false } });
        expand(sectionOf(key));
        select(null);
        showDefinition(true);
        go({ key });
        add(null);
        setName('');
      }}>
        <ModelRowNameField autoFocus value={workName} duplicate={duplicate} onChange={setName} />
        <Button type="submit" variant="outline" disabled={invalidName}>{t('models.confirmAdd')}</Button>
        <Button type="button" variant="quiet" onClick={() => { add(null); setName(''); }}>{t('models.cancel')}</Button>
      </form>
    );
  };
  const workBranch = (row: RowDraft, showChildren: boolean): ReactNode => {
    const { work } = row.key;
    const order = modelOrderKey(scope, work);
    const active = section === sectionOf(order);
    const own = row.key.project === scope;
    const children = (byParent.get(work) ?? []).filter(child => showChildren || matches(child));
    const targets = new Map<string, NonNullable<Target>>();
    for (const { key } of table.orders) {
      if (key.work === work && key.target) targets.set(JSON.stringify(key.target), key.target);
    }
    if (active && target) targets.set(JSON.stringify(target), target);
    const groups = new Map<string, CheckTarget[]>();
    for (const item of targets.values()) {
      const group = groups.get(item.folder) ?? [];
      if (item.kind === 'check') group.push(item);
      groups.set(item.folder, group);
    }
    const hasChildren = children.length > 0 || groups.size > 0;
    const expanded = !folded.has(work) || !!queryText;
    const rowDirty = table.isDraft(row.key) || table.isDraft(order);
    const definitionName = row.definition.name || t('models.name');
    const editOrder = (item: Target) => {
      const key = modelOrderKey(scope, work, item);
      const available = editor.targets.filter(({ target }) => target.kind === 'folder'
        ? !groups.has(target.folder) : !targets.has(JSON.stringify(target)));
      return (
        <>
          <ModelRuleEditor key={id(key)} rule={key} context={context} />
          {!item && !!available.length && (
            <NativeSelect className="w-full min-w-0" aria-label={t('models.addTarget')} value=""
              onChange={event => { select(available[Number(event.target.value)]!.target); fold(new Set([...folded].filter(id => id !== work))); }}>
              <option value="" disabled>{t('models.addTarget')}</option>
              {available.map(({ target }, index) => <option key={index} value={index}>
                {target.kind === 'folder' ? target.folder : [target.folder, target.check, checkText(target)].filter(Boolean).join(' › ')}
              </option>)}
            </NativeSelect>
          )}
        </>
      );
    };
    const targetRow = (item: NonNullable<Target>) => {
      const title = orderTargetName(item);
      return <ModelRow title={title} tag={t(item.kind === 'folder' ? 'models.checkCategory' : 'models.check')}
        description={item.kind === 'check' ? checkText(item) : undefined}
        order={orderButton(modelOrderKey(scope, work, item), title)}>
        {active && !definitionOpen && same(target, item) && editOrder(item)}
      </ModelRow>;
    };
    return (
      <li key={work} className="min-w-0">
        <ModelRow title={definitionName} description={row.definition.description} order={orderButton(order, definitionName)}
          status={row.definition.deleted ? t('models.deleting') : rowDirty && !table.isDraft(order) ? t('models.draft') : undefined}
          edit={own ? {
            label: t('models.editRow', { name: definitionName }),
            open: active && definitionOpen,
            toggle: () => {
              expand(active && definitionOpen ? '' : sectionOf(order));
              select(null);
              showDefinition(true);
            },
          } : undefined}
          toggle={hasChildren && (
            <button type="button" className="grid h-9 w-full cursor-pointer place-items-center rounded-full text-muted enabled:hover:bg-hover enabled:hover:text-ink disabled:cursor-default narrow:h-11"
              aria-expanded={expanded} aria-controls={`model-children-${work}`}
              aria-label={t(expanded ? 'models.fold' : 'models.unfold', { name: definitionName })}
              onClick={() => {
                const next = new Set(folded);
                if (expanded) next.add(work); else next.delete(work);
                fold(next);
              }} disabled={!!queryText}>
              <Icon name="right" className={`size-3.5 motion-safe:transition-transform ${expanded ? 'rotate-90' : ''}`} />
            </button>
          )}>
          {active && (definitionOpen ? own && (
            <div data-rule={id(row.key)} className="grid min-w-0 gap-3">
              <fieldset className="grid min-w-0 gap-3" disabled={row.definition.deleted || !!row.restore}>
                <ModelRowNameField value={row.definition.name} duplicate={duplicateName(row)} onChange={name =>
                  change({ ...row, definition: { ...row.definition, name } })} />
                <Description value={row.definition.description} update={description =>
                  change({ ...row, definition: { ...row.definition, description } })} />
              </fieldset>
              {!row.restore && (
                <div className="flex flex-wrap items-center gap-2">
                  {!row.definition.parent && !row.definition.deleted && adding?.parent !== work &&
                    <Button type="button" variant="outline" className="narrow:min-h-11" onClick={() => startRow(work)}>
                      {t('models.addChild')}
                    </Button>}
                  <Button type="button" variant="quiet" className="narrow:min-h-11" onClick={() => {
                    if (!row.base) undoNewRow(work);
                    else change({ ...row, definition: { ...row.definition, deleted: !row.definition.deleted } });
                  }}>{t(row.definition.deleted ? 'models.undoDelete' : 'models.deleteWork')}</Button>
                </div>
              )}
              {adding?.parent === work && !row.definition.deleted && addRow(work)}
            </div>
          ) : !target && editOrder(null))}
        </ModelRow>
        {hasChildren && (
          <ModelChildren id={`model-children-${work}`} hidden={!expanded}>
            {[...groups.keys()].sort((a, b) => a.localeCompare(b)).map(folder => {
              const category: FolderTarget = { kind: 'folder', folder };
              const checks = groups.get(folder)!;
              return <li key={folder} className="min-w-0">
                {targetRow(category)}
                {!!checks.length && <ModelChildren>
                  {checks.map(item => <li key={JSON.stringify(item)} className="min-w-0">{targetRow(item)}</li>)}
                </ModelChildren>}
              </li>;
            })}
            {children.map(child => workBranch(child, true))}
          </ModelChildren>
        )}
      </li>
    );
  };
  const failureMessage = (): ReactNode => {
    if (!failure) return null;
    if (failure.kind === 'blocked') return t('models.saveBlocked');
    if (failure.kind === 'allocation') return t('models.allocationConflict');
    if (failure.kind === 'message') return failure.text;
    const { refusal, fallbackKey } = failure;
    switch (refusal.kind) {
      case 'duplicate_work_name': return t('models.duplicateName');
      case 'invalid_work_parent': return t('models.invalidParent');
      case 'work_parent_changed': return t('models.changedParent');
      case 'no_launch_candidates': {
        const key = refusal.key ?? fallbackKey;
        return t('models.noLaunchCandidates', { place: quote(key ? rulePlace(key) : name(scope)) });
      }
      case 'work_in_use': {
        const work = table.path(refusal.work);
        if (refusal.orders?.length) return t('models.workUnavailable', { work });
        const groups = [
          ['models.workInUseChildren', refusal.children?.map(key => table.definition(key.work ?? '')?.definition.name ?? rulePlace(key))],
          ['models.workInUseChecks', refusal.checks?.map(rulePlace)],
          ['models.workInUseOverrides', refusal.overrides?.map(key => name(key.project))],
          ['models.workInUseTasks', refusal.placements?.map(placement => placement.task)],
        ] as const;
        const list = new Intl.ListFormat(i18n.resolvedLanguage);
        return <>
          {t('models.workInUse', { work })}
          <ul className="my-1 grid gap-0.5">
            {groups.map(([label, values]) => !!values?.length &&
              <li key={label}>{t(label, { names: list.format([...new Set(values)]) })}</li>)}
          </ul>
        </>;
      }
    }
  };
  const failureText = failureMessage();
  const failureDestination = failure?.kind === 'refusal' ? refusalDestination(failure.refusal, failure.fallbackKey) : undefined;
  return (
    <div ref={top} className="@container/model-table min-w-0 wrap-anywhere">
      <fieldset disabled={pending || uncertain || disabled} className="min-w-0 border-0 p-0">
        <div className="mb-4 grid min-w-0 gap-2">
          <label className="grid min-w-0 gap-1 text-sm text-muted sm:max-w-sm">
            {t('models.scope')}
            <NativeSelect className="w-full min-w-0" value={scope ?? ''} onChange={event => {
              setScope(event.target.value || null);
              expand('');
              select(null);
              add(null);
              setName('');
              setFilter('');
              setShowDeleted(false);
              fold(new Set());
            }}>
              {[null, ...projects.map(item => item.id)].map(project =>
                <option key={project ?? ''} value={project ?? ''}>{name(project)}</option>)}
            </NativeSelect>
          </label>
          <p className="text-sm text-muted">{t(scope ? 'models.projectHint' : 'models.globalHint')}</p>
        </div>
        <div className="min-w-0 ps-(--model-tree-step) [--model-tree-step:--spacing(7)] narrow:[--model-tree-step:--spacing(8)] [--model-value-width:62cqi] @sm/model-table:[--model-value-width:max(10rem,34cqi)] @xl/model-table:[--model-value-width:40cqi]">
          {!scope && <div className="mb-5">
            {stack(modelOrderKey(null, null, null, true), t('agentSettings.coordinatorStack.title'), t('models.coordinatorHint'))}
          </div>}
          <div className="grid min-w-0 gap-3">
            <div className="flex flex-wrap items-end justify-between gap-2 ps-2">
              <div className="min-w-0">
                <h2 className="text-lg font-semibold">{t('models.works')}</h2>
                <p className="text-sm text-muted">{t('models.workGuide')}</p>
              </div>
              {adding?.parent !== null && <Button type="button" variant="outline" className="narrow:min-h-11"
                onClick={() => startRow(null)}>{t('models.add')}</Button>}
            </div>
            <div className="flex flex-wrap items-center gap-2 ps-2">
              <Input type="search" aria-label={t('models.filter')} placeholder={t('models.filter')} className="min-w-36 flex-1 narrow:min-h-11"
                value={filter} onChange={event => setFilter(event.target.value)} />
              <Button type="button" variant="quiet" aria-expanded={showDeleted} className="narrow:min-h-11"
                onClick={() => setShowDeleted(!showDeleted)}>{t('models.deleted')}</Button>
            </div>
            {showDeleted && (
              <div className="grid min-w-0 gap-2 rounded-md border border-line p-2">
                {deleted.isError ? <Button variant="ref" onClick={() => void deleted.refetch()}>{t('models.retry')}</Button> :
                  deleted.isPending ? <PendingRegion pending shape="settingsAi" /> :
                  (() => {
                    const rows = deleted.data?.rows.filter(row => row.key.kind === 'row' && row.key.project === scope) ?? [];
                    return rows.length ? rows.map(row =>
                      <RowHistory key={id(row.key)} view={row} context={context} />) :
                      <p className="text-sm text-muted">{t('models.noDeleted')}</p>;
                  })()}
              </div>
            )}
            {stack(modelOrderKey(scope), t('models.default'), t('models.defaultHint'))}
            {adding?.parent === null && addRow(null)}
            <ul className="min-w-0 list-none divide-y divide-line p-0">
              {topRows.map(row => workBranch(row, matches(row)))}
            </ul>
            {queryText && !topRows.length && <p className="text-sm text-muted">{t('models.noMatch')}</p>}
          </div>
        </div>
      </fieldset>
      {actions &&
        createPortal(
          <>
            {dirty && (
              <div className="mb-2 grid max-h-[30dvh] gap-2 overflow-y-auto wrap-anywhere">
                {drafts.size > 1 && (
                  <label className="flex items-center gap-2 text-sm">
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
                  ? t('models.unsaved', { count: drafts.size }) +
                    (counts.size > 1 ? ' · ' + [...counts].map(([project, count]) => name(project) + ' ' + count).join(' · ') : '')
                  : t('settings.status.saved')
              }
              issues={
                (failureText || (attempted && issues.some(item => item.field !== 'duplicateName'))) && (
                  <FieldError className="mt-0">
                    {failureText}
                    {failure?.kind === 'allocation' && (
                      <Button variant="ref" className="ms-1.5" onClick={async () => {
                        const latest = await query.refetch();
                        const nextWork = latest.data?.editor?.nextWork;
                        if (!latest.isSuccess || !nextWork) return;
                        const next = renumberNewWork(drafts, reasons, nextWork);
                        const edited = [...drafts.values()].find(row => sectionOf(row.key) === section)?.key.work;
                        if (edited && next.newIds.has(edited)) expand(JSON.stringify([next.newIds.get(edited)]));
                        updateDrafts(next.drafts, next.reasons);
                        fail(undefined);
                      }}>{t('models.retry')}</Button>
                    )}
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
                          {t('models.issueAt', { place: quote(rulePlace(key)), message: t('models.' + field) })}
                          <Button variant="ref" className="ms-1.5" onClick={() => visit(key, field)}>
                            {t('agentSettings.aiStack.showRow')}
                          </Button>
                        </div>
                      ))}
                    <p>{t('models.kept')}</p>
                  </FieldError>
                )
              }
            >
              <Button variant="outline" disabled={!dirty || pending || uncertain} onClick={discard}>
                {t('settings.discard')}
              </Button>
              <Button disabled={disabled || pending || (!uncertain && (!dirty || !!conflict || failure?.kind === 'allocation'))} onClick={submit}>
                {t(uncertain ? 'settings.server.checkSave' : 'settings.server.save')}
              </Button>
            </SettingsActions>
          </>,
          actions,
        )}
    </div>
  );
}
