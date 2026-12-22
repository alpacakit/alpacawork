import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  modelOrderKey,
  modelRuleId,
  MAX_MODEL_RULE_EDITS,
  projectModelReset,
  recommendedModelEdits,
  modelRowNameSchema,
  modelRuleKeySchema,
  modelRuleReferenceSchema,
  modelRowAllocationConflictSchema,
  modelRuleRowSchema,
  modelRulesReadResultSchema,
  type ModelOrderKey,
  type ModelRuleKey,
  type ModelRuleView,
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
import { DisclosureChevron, TreeDisclosureChevron } from '@/components/ui/disclosure';
import { Icon } from '@/components/ui/icon';
import { FieldError } from '@/components/ui/field';
import { SETTING_HEADING } from '@/components/settings/SettingSection';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { PendingRegion } from '@/components/ui/loadable';
import { Tag } from '@/components/ui/tag';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { menuRow } from '@/components/ui/menu-rows';
import { Message } from '@/components/ui/message';
import { moveMenuFocus } from '@/features/chrome/menu-move';
import { cn } from '@/lib/utils';
import { SettingsActions } from '@/components/settings/SettingsActions';
import { AgentLabel } from '@/features/people/AgentLabel';
import { agentModelName, modelLabel, type ModelLabel } from '@/domain/agent-label';
import { useSettingsDraft } from './settings-leave';
import { readServerAgents } from './server-agent-draft';
import { ChangeReasonField, changeReasonText } from '@/components/settings/ChangeReasonField';
import { Description, ModelRuleEditor } from './ModelRuleEditor';
import {
  issue,
  nextDraftWork,
  modelOrderPreview,
  renumberNewWork,
  identifyNewWork,
  modelTable,
  parseModelSaveRefusal,
  serialize,
  type Draft,
  type ModelSaveRefusal,
  type RowDraft,
  type Scope,
} from './model-draft';
import { plannedDrafts, restorationDrafts, stageDrafts, stageModelRemoval, resetModelDrafts, undoStage, type StagedChange } from './model-settings-stage';
import type { StackKind } from './AiStack';
import { activeStackRows } from './ai-stack-draft';
import { DeletedModelRows } from './DeletedModelRows';

type Target = ModelOrderKey['target'];
type CheckTarget = Extract<Target, { kind: 'check' }>;
type FolderTarget = Extract<Target, { kind: 'folder' }>;
type Editor = NonNullable<ReturnType<typeof modelRulesReadResultSchema.parse>['editor']>;
type SaveFailure =
  | { kind: 'message'; text: string }
  | { kind: 'blocked' }
  | { kind: 'allocation' }
  | { kind: 'refusal'; refusal: ModelSaveRefusal; fallbackKey?: ModelRuleKey };
const sectionOf = (key: ModelRuleKey) => (key.work ? JSON.stringify([key.work]) : modelRuleId(key));
const same = (a: Target, b: Target) => JSON.stringify(a) === JSON.stringify(b);
const removesRule = (draft: Draft | undefined) => !!draft && ('definition' in draft ? draft.definition.deleted : !!draft.order.cleared);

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

// A pressed part's ground reaches past its words, so the words, the lines between rows and the headings share one edge.
const HANGING_PRESS = 'w-full rounded-sm px-2 py-2 text-start enabled:cursor-pointer enabled:hover:bg-hover narrow:min-h-11';

function ModelRow({ title, description, order, toggle, tag, status, edit, removal, children, standalone = false }: {
  /** Stands alone under no list heading, so its name is the heading. */
  standalone?: boolean;
  title: string;
  description?: string;
  order: ReactNode;
  toggle?: ReactNode;
  tag?: string;
  status?: string;
  edit?: { label: string; open: boolean; toggle: () => void };
  removal?: { active: boolean; note: ReactNode };
  children?: ReactNode;
}) {
  const removed = removal?.active;
  const name = <>
    <span className={cn('min-w-0 wrap-anywhere', removed && 'text-muted line-through')}>{title}</span>
    {edit && <Icon name="edit" className={cn('size-3.5 flex-none text-soft', removed && 'invisible')} />}
  </>;
  return (
    <section className="min-w-0">
      <div className={cn('-mx-2 grid min-w-0 items-start rounded-sm @max-sm/model-table:pb-1 @sm/model-table:grid-cols-[minmax(0,1fr)_min(var(--model-value-width),100%)] @sm/model-table:py-1', removed && 'bg-hover')}>
        {/* The edit button's press fills this block, so the description opens the row too while the fold stays beside the name.
            Stacked, a lone name sits at the bottom of its touch height, next to its model, unless a fold needs the room below it. */}
        <div className={cn('relative grid min-w-0 grid-cols-[minmax(0,1fr)] content-start rounded-sm px-2 py-2 narrow:min-h-11 @max-sm/model-table:pt-2.5 @max-sm/model-table:pb-1', !toggle && '@max-sm/model-table:content-end', edit && !removed && 'has-[[data-row-edit]:hover]:bg-hover')}>
          <div className="flex min-w-0 items-start gap-x-1.5 text-base">
            <h3 tabIndex={-1} className={cn('flex min-w-0 flex-wrap items-center gap-x-1.5', standalone ? SETTING_HEADING : 'text-base font-medium')} aria-label={tag ? undefined : title}>
              {edit
                ? <button type="button" data-row-edit disabled={removed}
                    className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-start after:absolute after:inset-0 enabled:cursor-pointer"
                    aria-label={edit.label} aria-expanded={edit.open} onClick={edit.toggle}>{name}</button>
                : <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">{name}</span>}
              {tag && <Tag className="max-w-full whitespace-normal">{tag}</Tag>}
            </h3>
            {toggle && <div className="relative flex h-lh flex-none items-center">{toggle}</div>}
          </div>
          {description && <p className={cn('text-sm text-pretty text-muted [word-break:auto-phrase]', removed && 'line-through')}>{description}</p>}
          {status && <p className={cn('text-xs text-muted', removed && 'invisible')}>{status}</p>}
        </div>
        {/* Both states size the same grid track, including any wrapped notice. */}
        <div className="grid min-w-0">
          <div className={cn('col-start-1 row-start-1 min-w-0', removed && 'invisible')} aria-hidden={removed} inert={removed}>{order}</div>
          {removal && <div className={cn('col-start-1 row-start-1 min-w-0 self-center', !removed && 'invisible')}
            aria-hidden={!removed} inert={!removed}>{removal.note}</div>}
        </div>
      </div>
      {children && <div className="grid min-w-0 gap-3 pt-1 pb-4">{children}</div>}
    </section>
  );
}

function ModelChildren({ children, id, hidden }: { children: ReactNode; id?: string; hidden?: boolean }) {
  return <ul id={id} hidden={hidden} className="ms-6 list-none divide-y divide-line border-t border-line p-0">
    {children}
  </ul>;
}

/** What a row runs on. A row with an order of its own reads in ink; one that follows another stays quiet and says whom. */
function ModelOrderButton({ label, open, onClick, preview, inherited, notes, ruleKey }: {
  label: string;
  open: boolean;
  onClick: () => void;
  preview?: { agent: string; model: ModelLabel };
  inherited?: string;
  notes: { text: string; warning?: boolean }[];
  ruleKey: string;
}) {
  const { t } = useTranslation('panels');
  const description = useId();
  const lines = inherited ? [{ text: inherited, warning: false }, ...notes] : notes;
  return (
    <button type="button" data-model-order={ruleKey}
      className={cn(HANGING_PRESS, 'flex min-w-0 items-center justify-between gap-2')}
      aria-label={label} aria-describedby={description} aria-expanded={open} onClick={onClick}>
      <span id={description} className="grid min-w-0">
        <span className={cn('flex min-h-[1lh] min-w-0 items-center text-base', inherited ? 'text-muted' : 'font-medium')}>
          {preview ? <AgentLabel agent={preview.agent} label={preview.model} wrap /> : t('models.unavailable')}
        </span>
        {!!lines.length && <span className="text-sm text-muted wrap-anywhere [text-spacing-trim:trim-start] [word-break:auto-phrase]">
          {lines.map(({ text, warning }, index) => (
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
  const profiles = useMemo(() => server.data && readServerAgents(server.data.agentsText, server.data.modelLists), [server.data]);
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
  const [menu, setMenu] = useState(false);
  const [restoring, setRestoring] = useState<string>();
  const [restoreError, setRestoreError] = useState(false);
  const [removals, setRemovals] = useState(new Map<string, StagedChange>());
  const [batch, setBatch] = useState<{ stage: StagedChange; label: string }>();
  const deletedHeading = useId();
  const [removalFocus, setRemovalFocus] = useState<{ key: string; action: 'undo' | 'order' }>();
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
  const savedPreviews = useMemo(() => new Map(editor?.previews.map(({ key, first }) => [modelRuleId(key), first])), [editor]);
  const ruleViews = useMemo(() => [...query.data?.rows ?? [], ...editor?.related ?? []], [query.data, editor]);
  const viewByKey = useMemo(() => new Map(ruleViews.map(row => [modelRuleId(row.key), row])), [ruleViews]);
  const workById = useMemo(() => new Map(ruleViews.flatMap(view => view.key.kind === 'row'
    ? [[view.key.work, view] as const] : [])), [ruleViews]);
  useEffect(() => {
    const times = query.data?.rows.flatMap((row) => (row.active?.expiresAt ? [Date.parse(row.active.expiresAt)] : [])) ?? [];
    if (!times.length) return;
    const timer = setTimeout(() => void query.refetch(), Math.min(2147483647, Math.max(1000, Math.min(...times) - Date.now())));
    return () => clearTimeout(timer);
  }, [query.dataUpdatedAt, query.refetch]);
  const scopes: Scope[] = [];
  for (let current = scope; current; current = projects.find((item) => item.id === current)?.parentId ?? null) scopes.push(current);
  scopes.push(null);
  const table = useMemo(() => modelTable(ruleViews, drafts, scopes, agents), [ruleViews, drafts, scope, projects, agents]);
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
    setRemovals(new Map());
    setBatch(undefined);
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
  useSettingsDraft({ dirty: dirty || (!!adding && !!workName), busy: pending || !!restoring, discard });
  const updateDrafts = (next: Map<string, Draft>, draftReasons = reasons, nextWork = editor?.nextWork) => {
    if (!next.size) return discard();
    if (!nextWork) return;
    const numbered = renumberNewWork(identifyNewWork(next), draftReasons, nextWork);
    if (perRow && numbered.drafts.size === 1) {
      setReason(numbered.reasons.get([...numbered.drafts.keys()][0]!) ?? '');
      setSeparate(false);
    }
    const moved = new Map([...drafts.values()].flatMap(row => {
      if (!('definition' in row) || !row.localWork) return [];
      const work = numbered.newIds.get(row.localWork);
      return work === row.key.work ? [] : [[row.key.work, work] as const];
    }));
    if (moved.size) {
      fold(before => new Set([...before].flatMap(work => moved.has(work) ? moved.get(work) ?? [] : work)));
      const edited = [...moved].find(([work]) => JSON.stringify([work]) === section);
      if (edited) expand(edited[1] ? JSON.stringify([edited[1]]) : '');
      if (adding?.parent && moved.has(adding.parent)) {
        const parent = moved.get(adding.parent);
        add(parent ? { parent } : null);
      }
    }
    setReasons(numbered.reasons);
    setDrafts(numbered.drafts);
    return numbered;
  };
  const change = (...changes: Draft[]) => {
    const next = new Map(drafts);
    for (const row of changes) {
      if ('order' in row && row.order.cleared && !row.base?.active) next.delete(modelRuleId(row.key));
      else if ('definition' in row && !row.restore && row.base?.active &&
        JSON.stringify(row.definition) === JSON.stringify(modelRuleRowSchema.parse(row.base.active.content))) next.delete(modelRuleId(row.key));
      else {
        const prior = drafts.get(modelRuleId(row.key));
        next.set(modelRuleId(row.key), 'order' in row && prior?.restore ? { ...row, restore: undefined } : row);
      }
    }
    const numbered = updateDrafts(next);
    if (!conflict) fail(undefined);
    return numbered;
  };
  const orderSource = (key: ModelOrderKey, source = table) => key.target ? orderTargetName(key.target)
    : key.work ? source.definition(key.work)?.definition.name ?? key.work : t('models.default');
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
      (el) => el.dataset.rule === modelRuleId(jump.key),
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
  useEffect(() => {
    if (!removalFocus) return;
    const button = [...top.current?.querySelectorAll<HTMLButtonElement>('[data-model-undo], [data-model-order]') ?? []]
      .find(button => (removalFocus.action === 'undo' ? button.dataset.modelUndo : button.dataset.modelOrder) === removalFocus.key);
    button?.focus();
    setRemovalFocus(undefined);
  }, [removalFocus]);
  const duplicateOf = (row: RowDraft) => row.key.project === scope && !row.definition.deleted
    ? table.siblingNamed(row.definition.parent, row.definition.name, row.key.work) : undefined;
  const overLimit = drafts.size > MAX_MODEL_RULE_EDITS;
  const issues = [...drafts.values()].flatMap(row => {
    const peer = 'definition' in row ? duplicateOf(row) : undefined;
    const field = peer ? row.restore ? 'restoreDuplicateName' : 'duplicateName' : issue(row, agents);
    return field ? [{ key: row.key, field, peer }] : [];
  });
  const submit = async () => {
    if (!uncertain && overLimit) return;
    attempt(true);
    const first = issues[0];
    if (first && !uncertain) {
      if (first.field !== 'restoreDuplicateName') visit(first.key, first.field);
      return;
    }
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
          if (refusal.kind === 'duplicate_work_name' && refusal.row) void query.refetch();
          else if (destination) visit(destination.key, destination.field);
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
  const applyStage = (stage: StagedChange, reveal = true) => {
    updateDrafts(stage.applied, stage.appliedReasons);
    expand('');
    select(null);
    add(null);
    if (reveal) {
      setFilter('');
      fold(new Set());
    }
    fail(undefined);
  };
  const undo = (stage: StagedChange) => {
    const next = undoStage(stage, drafts, reasons);
    updateDrafts(next.drafts, next.reasons);
    fail(undefined);
  };
  const undoRemoval = (key: ModelRuleKey) => {
    const encoded = modelRuleId(key);
    const stage = removals.get(encoded);
    if (!stage) return;
    undo(stage);
    setRemovalFocus({ key: modelRuleId(modelOrderKey(key.project, key.work, key.kind === 'order' ? key.target : null)), action: 'order' });
    const next = new Map(removals);
    next.delete(encoded);
    setRemovals(next);
  };
  const resetRows = () => {
    const keep = resetModelDrafts(scope, drafts, reasons, removals);
    const changes = scope ? projectModelReset(scope, ruleViews) :
      recommendedModelEdits(editor.recommended ?? [], ruleViews, nextDraftWork(editor.nextWork, keep.drafts));
    const stage = stageDrafts(drafts, reasons, keep.drafts, plannedDrafts(changes, ruleViews), keep.reasons);
    if (!changes.length && stage.applied.size === drafts.size &&
        [...stage.applied].every(([id, draft]) => drafts.get(id) === draft)) return;
    applyStage(stage);
    if (stage.applied.size) setBatch({ stage, label: t(scope ? 'models.projectResetDraft' : 'models.resetDraft') });
  };
  const restoreRow = async (row: ModelRuleView) => {
    if (!row.key.work || restoring) return;
    setRestoring(row.key.work);
    setRestoreError(false);
    try {
      const result = await api.request(commandRoute('model/rules/list') + '?' + new URLSearchParams({
        editor: 'settings', deleted: 'true', work: row.key.work, ...(scope && { project: scope }),
      }), modelRulesReadResultSchema);
      const versions = result.editor?.restoration;
      if (!versions?.length) {
        setRestoreError(true);
        return;
      }
      const stage = stageDrafts(drafts, reasons, drafts, restorationDrafts(versions));
      applyStage(stage);
      setBatch({ stage, label: t('models.restoreDraft', { name: modelRuleRowSchema.parse(row.latest!.content).name }) });
      setShowDeleted(false);
    } catch {
      setRestoreError(true);
    } finally {
      setRestoring(undefined);
    }
  };
  // The previous order sizes the removed row. The live table still supplies previews to other rows.
  const beforeRemoval = new Map<string, typeof table>();
  for (const stage of [...removals.values(), ...(batch ? [batch.stage] : [])]) {
    let previousTable: typeof table | undefined;
    for (const [id, draft] of stage.applied) {
      if (!removesRule(drafts.get(id)) || !removesRule(draft) || removesRule(stage.previous.get(id))) continue;
      previousTable ??= modelTable(ruleViews, stage.previous, scopes, agents);
      beforeRemoval.set(id, previousTable);
    }
  }
  const preview = (key: ModelOrderKey, source: typeof table): { agent: string; model: ModelLabel } | undefined => {
    const first = modelOrderPreview(source, key, savedPreviews, agents);
    if (!first) return;
    const { agent, effective } = first;
    const model = effective.model || agent;
    const named = effective.effort ? agentModelName(model, effective.effort, agent) : { model, full: model };
    return { agent, model: modelLabel(named.full, [named]) };
  };
  const orderButton = (key: ModelOrderKey, title: string, source = table) => {
    const current = source.resolve(key);
    const status = source.isDraft(key) ? t('models.draft')
      : scope && current && modelRuleId(current.key) === modelRuleId(key) ? t('models.local')
      : undefined;
    const inherited = current && modelRuleId(current.key) !== modelRuleId(key)
      ? current.key.work === key.work && same(current.key.target, key.target)
        ? current.key.project ? t('models.inheritScope', { name: name(current.key.project) }) : t('models.inheritGlobal')
        : t('models.inherit', { name: orderSource(current.key, source) })
      : undefined;
    const unavailable = current && !source.isDraft(current.key) ? current.base?.unavailable.length : 0;
    const deadline = current?.state !== 'normal' && current?.until
      ? t('models.endsOn', { date: new Date(current.until).toLocaleDateString() }) : undefined;
    const fallback = current && activeStackRows(current.rows, agents).slice(1)
      .map(candidate => candidate.values.model || candidate.agent).join(' → ');
    const notes = [
      ...(status ? [{ text: status }] : []),
      ...(unavailable ? [{ text: t('models.unavailableCandidates', { count: unavailable }), warning: true }] : []),
      ...(current?.fixed ? [{ text: t('models.fixed') }] : []),
      ...(deadline ? [{ text: deadline }] : []),
      ...(fallback && !inherited ? [{ text: t('models.fallbackModels', { models: fallback }) }] : []),
    ];
    return <ModelOrderButton ruleKey={modelRuleId(key)} preview={preview(key, source)} inherited={inherited} notes={notes} label={t('models.editOrder', { name: title })}
      open={section === sectionOf(key) && !definitionOpen && same(target, key.target)} onClick={() => openOrder(key)} />;
  };
  const stack = (key: ModelOrderKey, title: string, description: string, standalone = false) => {
    const open = section === sectionOf(key);
    return (
      <div className="min-w-0 border-b border-line">
        <ModelRow standalone={standalone} title={title} description={description} order={orderButton(key, title)}>
          {open && <ModelRuleEditor rule={key} context={context} />}
        </ModelRow>
      </div>
    );
  };
  const counts = new Map<Scope, number>();
  for (const { key } of drafts.values()) counts.set(key.project, (counts.get(key.project) ?? 0) + 1);
  const removedProjects = new Set([...drafts.values()].flatMap(draft => {
    if (!draft.key.project || draft.key.project === scope || !draft.key.work) return [];
    const definition = workById.get(draft.key.work);
    const removal = definition && drafts.get(modelRuleId(definition.key));
    if (!removal || !('definition' in removal) || !removal.definition.deleted) return [];
    return [name(draft.key.project)];
  }));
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
  const addRow = (parent: string | null) => {
    const duplicate = !!table.siblingNamed(parent, workName);
    const invalidName = duplicate || !modelRowNameSchema.safeParse(workName).success;
    return (
      <form className="flex min-w-0 flex-wrap items-end gap-2 py-2" onSubmit={(event) => {
        event.preventDefault();
        if (invalidName) return;
        const localWork = crypto.randomUUID();
        const draftKey = { kind: 'row', project: scope, work: nextDraftWork(editor.nextWork, drafts) } as const;
        const numbered = change({ key: draftKey, localWork, definition: { name: workName.trim(), description: '', parent, deleted: false } });
        const key = { ...draftKey, work: numbered?.newIds.get(localWork) ?? draftKey.work };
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
  const hasLocalOrder = (key: ModelOrderKey) => {
    const row = table.read(key);
    return !!row.base?.active || !!row.base?.latest?.expiresAt || table.isDraft(key) && !row.order.cleared;
  };
  const stageRemoval = (key: ModelRuleKey) => {
    const encoded = modelRuleId(key);
    const removal = stageModelRemoval(key, ruleViews, drafts, reasons);
    applyStage(removal, false);
    const undoable = removal.applied.has(encoded);
    if (undoable) setRemovals(new Map(removals).set(encoded, removal));
    setRemovalFocus({ key: encoded, action: undoable ? 'undo' : 'order' });
  };
  const removeButton = (key: ModelRuleKey, label: string) => {
    const text = t(key.kind === 'row' ? 'models.deleteNamed' : 'models.clearNamed', { name: label });
    return <Button variant="quiet" type="button" className="max-w-full justify-self-start text-start whitespace-normal narrow:min-h-11"
      onClick={() => stageRemoval(key)}>{text}</Button>;
  };
  const removalNote = (key: ModelRuleKey, definitionDeleted: boolean, canUndo = true) => {
    const id = modelRuleId(key);
    const undoAvailable = canUndo && removals.has(id);
    return <div className="flex items-center justify-between gap-x-2 px-2 text-xs text-muted">
      <span className="min-w-0">{t(definitionDeleted ? 'models.willDelete' : 'models.willClear')}</span>
      <Button variant="ref" className={cn('min-h-10 shrink-0', !undoAvailable && 'invisible')} aria-hidden={!undoAvailable} disabled={!undoAvailable}
        data-model-undo={undoAvailable ? id : undefined}
        onClick={() => undoRemoval(key)}>{t('models.undoDelete')}</Button>
    </div>;
  };
  const workBranch = (row: RowDraft, showChildren: boolean): ReactNode => {
    const { work } = row.key;
    const order = modelOrderKey(scope, work);
    const active = section === sectionOf(order);
    const own = row.key.project === scope;
    const children = (byParent.get(work) ?? []).filter(child => showChildren || child.definition.deleted || matches(child));
    const targets = new Map<string, NonNullable<Target>>();
    for (const { key } of table.orders) {
      if (key.work === work && key.target) targets.set(JSON.stringify(key.target), key.target);
    }
    for (const [encoded, draft] of drafts) {
      if (draft.key.kind === 'order' && draft.key.work === work && draft.key.target && draft.key.project === scope &&
          ('order' in draft && draft.order.cleared || viewByKey.has(encoded))) {
        targets.set(JSON.stringify(draft.key.target), draft.key.target);
      }
    }
    if (active && target) targets.set(JSON.stringify(target), target);
    const groups = new Map<string, CheckTarget[]>();
    for (const item of targets.values()) {
      const group = groups.get(item.folder) ?? [];
      if (item.kind === 'check') group.push(item);
      groups.set(item.folder, group);
    }
    const hasChildren = children.length > 0 || groups.size > 0;
    const expanded = row.definition.deleted || !folded.has(work) || !!queryText;
    const definitionName = row.definition.name || t('models.name');
    const editOrder = (item: Target) => {
      const key = modelOrderKey(scope, work, item);
      const available = editor.targets.filter(({ target }) => target.kind === 'folder'
        ? !groups.has(target.folder) : !targets.has(JSON.stringify(target)));
      return (
        <>
          <ModelRuleEditor key={modelRuleId(key)} rule={key} context={context} />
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
      const key = modelOrderKey(scope, work, item);
      const removed = row.definition.deleted || removesRule(drafts.get(modelRuleId(key)));
      const source = beforeRemoval.get(modelRuleId(row.definition.deleted ? row.key : key));
      return <ModelRow title={title} tag={t(item.kind === 'folder' ? 'models.checkCategory' : 'models.check')}
        description={item.kind === 'check' ? checkText(item) : undefined}
        removal={{ active: removed, note: removalNote(key, false, !row.definition.deleted) }}
        order={orderButton(key, title, removed ? source : undefined)}>
        {!removed && active && !definitionOpen && same(target, item) && <>
          {editOrder(item)}
          {hasLocalOrder(key) && removeButton(key, title)}
        </>}
      </ModelRow>;
    };
    const cleared = removesRule(drafts.get(modelRuleId(order)));
    const removed = row.definition.deleted || cleared;
    const removalKey = row.definition.deleted ? row.key : order;
    const source = removed ? beforeRemoval.get(modelRuleId(removalKey)) ?? table : table;
    return (
      <li key={row.localWork ?? work} className="min-w-0">
        <ModelRow title={definitionName} description={row.definition.description}
          order={orderButton(order, definitionName, source)}
          removal={{ active: removed, note: removalNote(removalKey, row.definition.deleted || own && !cleared,
            !row.definition.parent || !table.definition(row.definition.parent)?.definition.deleted) }}
          status={source.isDraft(row.key) && !source.isDraft(order) ? t('models.draft') : undefined}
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
            <button type="button" className="grid size-8 flex-none cursor-pointer place-items-center rounded-sm text-muted enabled:hover:bg-hover enabled:hover:text-ink disabled:cursor-default narrow:size-11"
              aria-expanded={expanded} aria-controls={`model-children-${work}`}
              aria-label={t(expanded ? 'models.fold' : 'models.unfold', { name: definitionName })}
              onClick={() => {
                const next = new Set(folded);
                if (expanded) next.add(work); else next.delete(work);
                fold(next);
              }} disabled={row.definition.deleted || !!queryText}>
              <TreeDisclosureChevron open={expanded} />
            </button>
          )}>
          {removed || !active ? null : definitionOpen ? own && (
            <div data-rule={modelRuleId(row.key)} className="grid min-w-0 gap-3">
              <fieldset className="grid min-w-0 gap-3" disabled={!!row.restore}>
                <ModelRowNameField value={row.definition.name} duplicate={!row.restore && !!duplicateOf(row)} onChange={name =>
                  change({ ...row, definition: { ...row.definition, name } })} />
                <Description value={row.definition.description} update={description =>
                  change({ ...row, definition: { ...row.definition, description } })} />
              </fieldset>
              {!row.restore && <div className="flex flex-wrap items-center justify-between gap-2">
                {!row.definition.parent && adding?.parent !== work &&
                  <Button type="button" variant="outline" className="narrow:min-h-11" onClick={() => startRow(work)}>
                    {t('models.addChild')}
                  </Button>}
                {removeButton(row.key, definitionName)}
              </div>}
              {adding?.parent === work && addRow(work)}
            </div>
          ) : !target && <>
            {editOrder(null)}
            {!own && !row.restore && hasLocalOrder(order) && removeButton(order, definitionName)}
          </>}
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
      case 'duplicate_work_name': {
        const rejected = refusal.key ?? fallbackKey;
        const sent = rejected && drafts.get(modelRuleId(rejected));
        if (!refusal.row) return t(sent?.restore ? 'models.restoreDuplicateName' : 'models.duplicateName');
        const peer = viewByKey.get(modelRuleId(refusal.row))?.active;
        const rowName = peer ? modelRuleRowSchema.parse(peer.content).name :
          sent && 'definition' in sent ? sent.definition.name : undefined;
        return <>
          {rowName && t('models.duplicateAt', { place: name(refusal.row.project), name: rowName })}
          {sent?.restore ? <p>{t('models.restoreDuplicateName')}</p> : !rowName && t('models.duplicateName')}
        </>;
      }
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
  const failureDestination = failure?.kind === 'refusal' && failure.refusal.kind !== 'duplicate_work_name'
    ? refusalDestination(failure.refusal, failure.fallbackKey) : undefined;
  return (
    <div ref={top} className="@container/model-table min-w-0 wrap-anywhere">
      <fieldset disabled={pending || uncertain || disabled || !!restoring} className="min-w-0 border-0 p-0 [--model-value-width:max(10.5rem,40cqi)]">
        <div className="mb-8 grid min-w-0 gap-2">
          <label className="grid min-w-0 items-center gap-y-1 text-sm text-muted @sm/model-table:grid-cols-[minmax(0,1fr)_min(var(--model-value-width)-1rem,100%)]">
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
        <div className="min-w-0">
          {!scope && <div className="mb-8">
            {stack(modelOrderKey(null, null, null, true), t('agentSettings.coordinatorStack.title'), t('models.coordinatorHint'), true)}
          </div>}
          <div className="min-w-0">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <h2 className={cn('min-w-0 flex-1', SETTING_HEADING)}>{t('models.works')}</h2>
              <Input type="search" aria-label={t('models.filter')} placeholder={t('models.filter')}
                className="min-h-control-sm py-1 narrow:min-h-11 @max-xl/model-table:order-last @xl/model-table:w-56"
                value={filter} onChange={event => setFilter(event.target.value)} />
              <div className="flex items-center gap-2">
                {adding?.parent !== null && <Button type="button" variant="outline" className="narrow:min-h-11"
                  onClick={() => startRow(null)}>{t('models.add')}</Button>}
                <Popover open={menu} onOpenChange={setMenu}>
                  <PopoverTrigger asChild>
                    <Button type="button" variant="outline" size="bar" aria-label={t('models.actions')} aria-haspopup="menu">
                      <Icon name="more" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" collisionPadding={8} role="menu" aria-label={t('models.actions')}
                    onKeyDown={moveMenuFocus} className="w-max max-w-[calc(100dvw-16px)] p-1">
                    <button type="button" role="menuitem" className={menuRow(false)} onClick={() => {
                      setMenu(false);
                      setShowDeleted(!showDeleted);
                      setRestoreError(false);
                    }}>{t('models.deleted')}</button>
                    <button type="button" role="menuitem" className={menuRow(false)} onClick={() => {
                      setMenu(false);
                      resetRows();
                    }}>{t(scope ? 'models.resetProject' : 'models.resetRecommended')}</button>
                  </PopoverContent>
                </Popover>
              </div>
            </div>
            {showDeleted && (
              <DeletedModelRows heading={deletedHeading} scope={scope} query={deleted} live={workById}
                close={() => setShowDeleted(false)} restore={restoreRow} error={restoreError}
                disabled={row => !!restoring || drafts.has(modelRuleId(row.key))} />
            )}
            {stack(modelOrderKey(scope), t('models.default'), t('models.defaultHint'))}
            {adding?.parent === null && addRow(null)}
            {topRows.length > 0 && <ul className="min-w-0 list-none divide-y divide-line p-0">
              {topRows.map(row => workBranch(row, matches(row)))}
            </ul>}
            {queryText && !topRows.length && <p className="text-sm text-muted">{t('models.noMatch')}</p>}
          </div>
        </div>
      </fieldset>
      {actions &&
        createPortal(
          <>
            {dirty && (
              <div className="mb-2 grid max-h-[30dvh] gap-2 overflow-y-auto wrap-anywhere">
                {batch && <Message size="band" tone="info" live title={batch.label} action={{
                  label: t('models.undoDelete'), disabled: pending || uncertain || !!restoring,
                  run: () => { undo(batch.stage); setBatch(undefined); },
                }} />}
                {!!removedProjects.size && <p className="text-sm text-muted">
                  {t('models.alsoClears', { names: new Intl.ListFormat(i18n.resolvedLanguage).format([...removedProjects]) })}
                </p>}
                {drafts.size > 1 && (
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" disabled={pending || uncertain || !!restoring} checked={separate}
                      onChange={(event) => setSeparate(event.target.checked)} />
                    {t('models.separateReasons')}
                  </label>
                )}
                {perRow ? [...drafts].map(([key, row]) => (
                  <ChangeReasonField key={key} label={rulePlace(row.key)} value={reasons.get(key) ?? ''}
                    disabled={pending || uncertain || !!restoring} onChange={(value) => setReasons(new Map(reasons).set(key, value))} />
                )) : dirty && <ChangeReasonField value={reason} onChange={setReason} disabled={pending || uncertain || !!restoring} />}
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
                (overLimit || failureText || (attempted && issues.some(item => item.field !== 'duplicateName'))) && (
                  <FieldError className="mt-0">
                    {overLimit && <p>{t('models.batchLimit', { count: MAX_MODEL_RULE_EDITS })}</p>}
                    {failureText}
                    {failure?.kind === 'allocation' && (
                      <Button variant="ref" className="ms-1.5" onClick={async () => {
                        const latest = await query.refetch();
                        const nextWork = latest.data?.editor?.nextWork;
                        if (!latest.isSuccess || !nextWork) return;
                        updateDrafts(drafts, reasons, nextWork);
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
                          next.delete(modelRuleId(conflict));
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
                      issues.filter(({ field }) => field !== 'duplicateName').map(({ key, field, peer }) => (
                        <div key={modelRuleId(key)}>
                          {t('models.issueAt', { place: quote(rulePlace(key)), message: t('models.' + field) })}
                          {(field !== 'restoreDuplicateName' || peer) &&
                            <Button variant="ref" className="ms-1.5" onClick={() => visit(peer?.key ?? key, field)}>
                              {t('agentSettings.aiStack.showRow')}
                            </Button>}
                        </div>
                      ))}
                    <p>{t('models.kept')}</p>
                  </FieldError>
                )
              }
            >
              <Button variant="outline" disabled={!dirty || pending || uncertain || !!restoring} onClick={discard}>
                {t('settings.discard')}
              </Button>
              <Button disabled={disabled || pending || !!restoring || (!uncertain && (!dirty || overLimit || !!conflict || failure?.kind === 'allocation'))} onClick={submit}>
                {t(uncertain ? 'settings.server.checkSave' : 'settings.server.save')}
              </Button>
            </SettingsActions>
          </>,
          actions,
        )}
    </div>
  );
}
