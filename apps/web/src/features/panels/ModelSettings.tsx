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
  useWorkspaceWritable,
  useWriteDisabled,
  type RootSettingsEdit,
  type RootSettingsResult,
} from '@/data/queries';
import { intentKey, useCheckShownHere, useWriteIntent } from '@/data/write-intent';
import { Button } from '@/components/ui/button';
import { useOpeningState } from '@/components/ui/opened-place';
import { DisclosureBody, DisclosureChevron, TreeDisclosureChevron } from '@/components/ui/disclosure';
import { Icon } from '@/components/ui/icon';
import { FieldError, FieldHint } from '@/components/ui/field';
import { ReadFailure } from '@/components/ui/loadable';
import { SettingGroupLabel } from '@/components/settings/SettingGroupLabel';
import { AddButton } from '@/components/settings/AddButton';
import { HeldWords, SettingOrigin, SettingOriginRoom, useAboveWords, type OriginWords } from '@/components/settings/SettingOrigin';
import { openChangeHistory } from '@/features/change-history/open';
import { changeHistoryPlace } from '@/features/change-history/place';
import { SettingList } from '@/components/settings/SettingList';
import { SettingRow } from '@/components/settings/SettingRow';
import { SettingPlaceholder } from '@/components/settings/SettingPlaceholder';
import { SETTING_HEADING } from '@/components/settings/SettingSection';
import { Input } from '@/components/ui/input';
import { SearchInput } from '@/components/ui/search-input';
import { NativeSelect } from '@/components/ui/native-select';
import { Bar, RegionSkeleton } from '@/components/ui/skeleton';
import { Tag } from '@/components/ui/tag';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { menuRow } from '@/components/ui/menu-rows';
import { Message } from '@/components/ui/message';
import { moveMenuFocus } from '@/components/ui/menu-move';
import { useSteadySend } from '@/data/send-wait';
import { cn } from '@/lib/utils';
import { afterPaint } from '@/lib/later';
import { SettingsActions, useDraftStatus } from '@/components/settings/SettingsActions';
import { notify } from '@/lib/notify';
import { AgentLabel } from '@/features/people/AgentLabel';
import { agentModelName, modelLabel, type ModelLabel } from '@/domain/agent-label';
import { formatCalendarDate } from '@/domain/time';
import { useSettingsDraft } from './settings-leave';
import { readServerAgents } from './server-agent-draft';
import { ChangeReasonField, changeReasonText } from '@/components/settings/ChangeReasonField';
import { candidateModelName, DefinitionFold, Description, ModelRuleEditor } from './ModelRuleEditor';
import {
  excludes,
  issue,
  nextDraftWork,
  sameOrder,
  modelOrderPreview,
  renumberNewWork,
  identifyNewWork,
  modelTable,
  defaultOrder,
  parseModelSaveRefusal,
  serialize,
  type Draft,
  type ModelSaveRefusal,
  type OrderDraft,
  type RowDraft,
  type Scope,
} from './model-draft';
import { plannedDrafts, restorationDrafts, stageDrafts, stageModelRemoval, resetModelDrafts, undoStage, type StagedChange } from './model-settings-stage';
import type { StackKind } from './AiStack';
import { activeStackRows, writtenRows } from './ai-stack-draft';
import { DeletedModelRows } from './DeletedModelRows';

type Target = ModelOrderKey['target'];
type CheckTarget = Extract<Target, { kind: 'check' }>;
type FolderTarget = Extract<Target, { kind: 'folder' }>;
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

/** How far what a row holds is set in under its name: as on the other tabs, and a small step where the list is so
 * narrow that two levels of that would cut a select's value short. */
const SET_IN = 'ms-2 @sm/model-table:ms-6';

/**
 * One row of the list. Its order's button covers the whole row, so a press anywhere on it opens the one panel under it;
 * only the fold of its children stands above that. Its ground and its words stand as any settings row's do.
 */
function ModelRow({ title, description, origin, order, toggle, tag, status, removal, open = false, children }: {
  title: string;
  description?: string;
  /** Whose order the row runs on, in a project's settings (a SettingOrigin). */
  origin?: ReactNode;
  order: ReactNode;
  toggle?: ReactNode;
  tag?: string;
  status?: string;
  /** `gone`: the row itself goes, not only its order. */
  removal?: { active: boolean; gone: boolean; note: ReactNode };
  /** Whether what the row holds (`children`, given also while closed so it can fold away) is unfolded. */
  open?: boolean;
  children?: ReactNode;
}) {
  const removed = removal?.active;
  const gone = removed && removal.gone;
  return (
    <section className="min-w-0">
      <div data-model-row className={cn('row-inset row-ground grid min-w-0 items-start gap-x-4 @sm/model-table:items-center pointer-fine:has-[[data-model-order]:hover]:[--row-ground:var(--hover)] @max-sm/model-table:pb-1 @sm/model-table:grid-cols-[minmax(0,1fr)_min(var(--model-value-width),100%)] @sm/model-table:py-1', removed && '[--row-ground:var(--hover)]')}>
        {/* Stacked, a lone name sits at the bottom of its touch height, next to its model, unless a fold needs the room below it. */}
        <div className={cn('grid min-w-0 grid-cols-[minmax(0,1fr)] content-start py-2 narrow:min-h-11 @max-sm/model-table:pb-1', !toggle && '@max-sm/model-table:content-end')}>
          <div className="flex min-w-0 items-start gap-x-1.5 text-base">
            <h3 tabIndex={-1} className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-base font-normal" aria-label={tag ? undefined : title}>
              <span className={cn('min-w-0 max-w-full wrap-anywhere', gone && 'text-muted line-through')}>{title}</span>
              {tag && <Tag className="max-w-full whitespace-normal">{tag}</Tag>}
            </h3>
            {toggle && <div className="relative z-1 flex h-lh flex-none items-center">{toggle}</div>}
          </div>
          {description && <FieldHint className={cn('mt-type-close text-pretty', gone && 'line-through')}>{description}</FieldHint>}
          {origin && <div className={cn(removed && 'invisible')} inert={removed}>{origin}</div>}
          {status && <FieldHint className={cn('mt-type-close', removed && 'invisible')}>{status}</FieldHint>}
        </div>
        {/* Both states size the same grid track, including any wrapped notice. */}
        <div className="grid min-w-0">
          <div className={cn('col-start-1 row-start-1 min-w-0', removed && 'invisible')} aria-hidden={removed} inert={removed}>{order}</div>
          {removal && <div className={cn('col-start-1 row-start-1 min-w-0 self-center', !removed && 'invisible')}
            aria-hidden={!removed} inert={!removed}>{removal.note}</div>}
        </div>
      </div>
      {/* Set in under the name; its lines start where its words do. */}
      {children && <DisclosureBody open={open} release>
        <SettingList className={cn('pb-2', SET_IN)}>{children}</SettingList>
      </DisclosureBody>}
    </section>
  );
}

/** The rows under a row. `headed` names them while what the row itself opened stands right above, set in alike. */
function ModelChildren({ children, id, hidden, headed }: { children: ReactNode; id?: string; hidden?: boolean; headed: boolean }) {
  const { t } = useTranslation('panels');
  return <div hidden={hidden} className={SET_IN}>
    {/* Unfolds with what stands above it; the line under it is the one between rows. */}
    <DisclosureBody open={headed} release>
      <SettingGroupLabel>{t('models.childRows')}</SettingGroupLabel>
      <div className="mx-(--row-inset,0px) border-t border-line" />
    </DisclosureBody>
    <ul id={id} className="row-lines list-none p-0">{children}</ul>
  </div>;
}

const NOTE_GAP = ' · ';
const joinNotes = (notes: { text: string }[]) => notes.map(({ text }) => text).join(NOTE_GAP);

/** What a row runs on. A row with an order of its own reads in ink; one that follows another (`follows`) stays quiet. */
function ModelOrderButton({ label, open, onClick, preview, follows, status, notes, ruleKey, saved }: {
  label: string;
  open: boolean;
  onClick: () => void;
  preview?: { agent: string; model: ModelLabel };
  follows: boolean;
  status?: string;
  notes: { text: string; warning?: boolean }[];
  ruleKey: string;
  /**
   * In a project's settings, the notes as saved. A reset changes the order in place there, so under the words the button
   * keeps the room of two lines, and the notes the room of the saved ones: others stay on one line, cut short, until a save.
   */
  saved?: string;
}) {
  const { t } = useTranslation('panels');
  const description = useId();
  const words = 'min-w-0 text-sm text-muted [text-spacing-trim:trim-start]', wraps = 'wrap-anywhere [word-break:auto-phrase]';
  return (
    <button type="button" data-model-order={ruleKey}
      className={cn('flex w-full min-w-0 items-center justify-between gap-2 py-2 text-start focus-cover enabled:cursor-pointer', saved !== undefined ? 'narrow:min-h-15' : 'narrow:min-h-11')}
      aria-label={label} aria-describedby={description} aria-expanded={open} onClick={onClick}>
      <span id={description} className="flex min-w-0 flex-wrap items-center gap-x-2">
        <span className={cn('flex min-h-[1lh] min-w-0 items-center text-base', follows ? 'text-muted' : 'font-medium')}>
          {preview ? <AgentLabel agent={preview.agent} label={preview.model} wrap /> : t('models.unavailable')}
        </span>
        {status && <span className="text-sm text-muted">{status}</span>}
        {(!!notes.length || !!saved) && <span className="grid min-w-0 basis-full grid-cols-[minmax(0,1fr)]">
          {!!saved && <HeldWords className={cn(words, wraps)}>{saved}</HeldWords>}
          <span className={cn('col-start-1 row-start-1', words, saved === undefined || saved === joinNotes(notes) ? wraps : 'truncate')}>
            {notes.map(({ text, warning }, index) => (
              <span key={text} className={warning ? 'text-warn' : undefined}>{index > 0 && NOTE_GAP}{text}</span>
            ))}
          </span>
        </span>}
      </span>
      <DisclosureChevron open={open} />
    </button>
  );
}

/** The tab of the open dialog this draft spans, in the settings and in a project's settings alike. */
const MODEL_DRAFT_TABS = ['models'] as const;

/**
 * The models each kind of work uses: the workspace's rules, or with `project` what that project and the projects
 * under it use in their place.
 */
export function ModelSettings({ project, actions, focus, request }: {
  project?: string;
  actions: HTMLElement | null;
  focus?: StackKind;
  request?: number;
}) {
  const { t, i18n } = useTranslation('panels');
  const draftStatus = useDraftStatus();
  const root = useWorkspaceInfo((info) => info.root);
  const projects = useProjects();
  const server = useServerSettings();
  const profiles = useMemo(() => server.data && readServerAgents(server.data.agentsText, server.data.modelLists), [server.data]);
  const agents = profiles?.ok ? profiles.value.agents : [];
  // Rules are edited in a draft of the device's own; only Save waits for serve.
  const writable = useWorkspaceWritable(), denied = useWriteDisabled();
  const scope: Scope = project ?? null;
  const aboveWords = useAboveWords();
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
  const deletedHeading = useId(), targetPick = useId();
  const [removalFocus, setRemovalFocus] = useState<{ key: string; action: 'undo' | 'order' }>();
  const [workName, setName] = useState('');
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const steady = useSteadySend(denied, () => drafts);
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
  const onScreen = useRef<ReturnType<typeof modelTable>>(undefined);
  const table = useMemo(() => modelTable(ruleViews, drafts, scopes, agents, onScreen.current), [ruleViews, drafts, scope, projects, agents]);
  useEffect(() => { onScreen.current = table; }, [table]);
  /** The rows with nothing of what is being edited: a project's rows keep the heights these give them until a save. */
  const savedTable = useMemo(() => modelTable(ruleViews, new Map(), scopes, agents), [ruleViews, scope, projects, agents]);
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
  useCheckShownHere(intent.key, uncertain && !!actions && !!editor && !!profiles?.ok);
  const dirty = drafts.size > 0;
  // A row being named is a change too, unless the row it goes under is to be deleted. Save goes to its field, as to any
  // field to put right, since only Add makes it one that is written.
  const naming = adding && (adding.parent === null || table.works.some(row => row.key.work === adding.parent && !row.definition.deleted))
    ? workName.trim() : '';
  const clearDrafts = () => {
    setDrafts(new Map());
    setRemovals(new Map());
    setBatch(undefined);
    setReason('');
    setSeparate(false);
    setReasons(new Map());
    fail(undefined);
    attempt(false);
    setConflict(undefined);
    if (!uncertain) intent.reset();
    // A row never saved goes with its draft, and with it one being named under it.
    if ([...drafts.values()].some(row => 'definition' in row && row.localWork && row.key.work === adding?.parent)) add(null);
  };
  const discard = () => {
    clearDrafts();
    add(null);
    setName('');
  };
  useSettingsDraft({ dirty: dirty || !!naming, busy: pending || !!restoring, tabs: MODEL_DRAFT_TABS, discard });
  const updateDrafts = (next: Map<string, Draft>, draftReasons = reasons, nextWork = editor?.nextWork) => {
    if (!next.size) return clearDrafts();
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
        next.set(modelRuleId(row.key), 'order' in row ? { ...row, rows: writtenRows(row.rows),
          ...(prior?.restore && row.restore === prior.restore && { restore: undefined }) } : row);
      }
    }
    const numbered = updateDrafts(next);
    if (!conflict) fail(undefined);
    return numbered;
  };
  const orderSource = (key: ModelOrderKey, source = table) => key.target ? orderTargetName(key.target)
    : key.work ? source.definition(key.work)?.definition.name ?? key.work : t('models.default');
  /** Whose order `key` follows, when it has none of its own. */
  const followsText = (key: ModelOrderKey, followed: ModelOrderKey, source = table) =>
    followed.work !== key.work || followed.coordinator !== key.coordinator || !same(followed.target, key.target)
      ? key.work && !followed.work ? t('models.inheritDefault')
        : t(key.coordinator && !followed.coordinator ? 'models.inheritModels' : 'models.inherit', { name: orderSource(followed, source) })
      : followed.project ? t('models.inheritScope', { name: name(followed.project) }) : t('models.inheritGlobal');
  const context = { table, scopes, agents, name, orderSource, followsText, change };
  const openOrder = (key: ModelOrderKey) => {
    expand(section === sectionOf(key) && same(target, key.target) ? '' : sectionOf(key));
    select(key.target);
    showDefinition(false);
  };
  const shown = useOpeningState() === 'shown';
  const visit = (key: ModelRuleKey, field?: string) => {
    // A rule of another scope has no row here; what names it says where it is.
    if (key.project !== scope) return;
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
    // The save row takes from the height the place is centred in, so it stands first.
    if (!jump || !editor || !shown || !actions) return;
    const block = Array.from(top.current?.querySelectorAll<HTMLElement>('[data-rule]') ?? []).find(
      (el) => el.dataset.rule === modelRuleId(jump.key),
    );
    if (!block) return;
    top.current?.querySelector<HTMLElement>('[aria-pressed=true]')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
    const reach = () => {
      const field =
        jump.field === 'description'
          ? block.querySelector<HTMLElement>('textarea')
          : jump.key.kind === 'row'
            ? block.querySelector<HTMLElement>('input:not(:disabled)')
            : jump.field === 'heading'
            ? block.closest('section')?.querySelector<HTMLElement>('h3')
            : jump.field === 'rule'
              ? block.querySelector<HTMLElement>('button')
              : (block.querySelector<HTMLElement>(
                  jump.field === 'expiryError'
                    ? '[data-expiry]'
                    : jump.field === 'reviewerError'
                      ? '[data-reviewer] select, [data-reviewer] button'
                      : '[aria-invalid=true], [data-ai-stack-add]',
                ) ?? block.querySelector('button'));
      (field ?? block).scrollIntoView?.({ block: 'center' });
      field?.focus({ preventScroll: true });
    };
    const more = block.querySelector<HTMLElement>('[data-details] > [aria-expanded=false]');
    // What it goes to inside a closed fold can be reached once the fold has opened.
    if (more && (jump.field === 'expiryError' || jump.field === 'reviewerError')) { more.click(); afterPaint(reach); }
    else reach();
    go(undefined);
  }, [jump, editor, shown, actions]);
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
    if (adding && naming && !uncertain) {
      setFilter('');
      afterPaint(() => {
        const field = top.current?.querySelector<HTMLElement>('[data-add-row] input');
        field?.scrollIntoView?.({ block: 'center' });
        field?.focus({ preventScroll: true });
      });
      return;
    }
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
      notify.success(t('models.saved'));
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
    return <ReadFailure what={t('models.loadError')} error={query.error ?? server.error ?? undefined}
      retry={() => {
        void query.refetch();
        void server.refetch();
      }} />;
  // The frames the tab opens with: the workspace's coordinator row, then the works under their heading. The row stands
  // with its words, its values still to come, so the heading under it stays where it is.
  if (!editor || !profiles) return <div className="grid min-w-0 gap-8 [--model-value-width:max(10.5rem,40cqi)] @container/model-table">
    <SettingList>
      {[...(!scope ? [[t('agentSettings.coordinatorStack.title'), t('models.coordinatorHint')] as const] : []),
        [t('models.default'), t('models.defaultHint')] as const].map(([title, description]) => <ModelRow key={title} title={title} description={description}
        order={<div className="py-2 text-sm" aria-busy="true"><Bar className="h-lh w-40 max-w-full" /><Bar className="h-lh w-28 max-w-full" /></div>} />)}
    </SettingList>
    <div>
      <h2 className={cn('m-0', SETTING_HEADING)}>{t('models.works')}</h2>
      <FieldHint className="mt-type-close">{t('models.worksHint')}</FieldHint>
      <SettingPlaceholder className="mt-2"><RegionSkeleton shape="settingRows" rows={3} /></SettingPlaceholder>
    </div>
  </div>;
  const applyStage = (stage: StagedChange, reveal = true) => {
    updateDrafts(stage.applied, stage.appliedReasons);
    expand('');
    select(null);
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
  /** The AIs of an order as words: the first with its effort, then those behind it, with theirs when `detailed`. */
  const orderWords = (order: OrderDraft, detailed = false) => {
    const [first, ...behind] = activeStackRows(order.rows, agents).filter(each => !excludes(order.order.exclude, each, agents));
    return {
      first: first ? candidateModelName(first, agents).full : t('models.unavailable'),
      fallback: behind.map(candidate => candidateModelName(candidate, agents)[detailed ? 'full' : 'model']).join(' → '),
    };
  };
  /** An order the row `key` runs on that stands on the same row, there or in a scope above. */
  const sameRow = (key: ModelOrderKey, order: OrderDraft) => modelRuleId({ ...order.key, project: key.project }) === modelRuleId(key);
  /** Whether nothing above has this row, or this check's own order: there is nothing on it to go back to. */
  const onlyHere = (key: ModelOrderKey, ownRow: boolean, source = table) => {
    if (!scope) return false;
    if (!key.target) return ownRow;
    const above = source.resolve(key, true);
    return ownRow || !above || !sameRow(key, above);
  };
  /** Whether the row runs on the project's own order. */
  const isLocal = (key: ModelOrderKey, source = table) => {
    const current = source.resolve(key);
    return !!current && modelRuleId(current.key) === modelRuleId(key);
  };
  /** The order the project's own one stands over, which its row names and goes back to. */
  const overridden = (key: ModelOrderKey, ownRow: boolean, source = table) =>
    scope && isLocal(key, source) && !onlyHere(key, ownRow, source) ? source.resolve(key, true) : undefined;
  /** An order that goes back to the one above, on a row that stays: its value there shows at once. */
  const resets = (key: ModelOrderKey, ownRow: boolean) => !!scope && !onlyHere(key, ownRow) && removesRule(drafts.get(modelRuleId(key)));
  /** What `above` holds, as far as it takes to tell it from the project's `current`. */
  const orderAbove = (key: ModelOrderKey, current: OrderDraft, above: OrderDraft) => {
    const from = !sameRow(key, above) ? orderSource(above.key) : above.key.project && name(above.key.project);
    const same = sameOrder(current, above, agents);
    const alike = (detailed: boolean) => {
      const [own, other] = [orderWords(current, detailed), orderWords(above, detailed)];
      return own.first === other.first && own.fallback === other.fallback;
    };
    const detailed = !same && alike(false);
    const [own, other] = [orderWords(current, detailed), orderWords(above, detailed)];
    // Another row of the table lists its own fallbacks: they are repeated here only to tell two equal first AIs apart.
    const value = !sameRow(key, above) && own.first !== other.first ? other.first : other.fallback ? t('models.withFallback', { first: other.first, models: other.fallback })
      : own.fallback && own.first === other.first ? t('models.withoutFallback', { first: other.first }) : other.first;
    return aboveWords(from, detailed && alike(true) ? t('models.otherwiseDiffers', { value }) : value, same);
  };
  /** What the line of a row says of whose order it runs on, or null when that needs no word. */
  const originWords = (key: ModelOrderKey, ownRow: boolean, source = table): OriginWords | null => {
    const current = source.resolve(key), above = overridden(key, ownRow, source);
    if (current && above) return { above: orderAbove(key, current, above) };
    return current?.key.project && current.key.project !== scope && sameRow(key, current) ? { project: name(current.key.project) } : null;
  };
  /** Whose order a row runs on. It has the room of a line also while it says nothing, so no row moves when an override comes or goes. */
  const orderOrigin = (key: ModelOrderKey, title: string, ownRow = false) => {
    if (!scope) return;
    const id = modelRuleId(key);
    // A check just picked has no order yet, so nothing of it is the project's.
    if (onlyHere(key, ownRow)) return ownRow && !key.target || isLocal(key) ? <SettingOrigin kind="only" text={t(key.target ? 'models.onlyTarget' : 'models.onlyRow')} /> : <SettingOriginRoom whole />;
    const saved = originWords(key, ownRow, savedTable);
    if (resets(key, ownRow)) return <SettingOrigin kind="reset" undoKey={id} saved={saved} onUndo={removals.has(id) ? () => undoRemoval(key) : undefined} />;
    const words = originWords(key, ownRow);
    if (!words) return <SettingOriginRoom whole />;
    return 'above' in words ? <SettingOrigin kind="own" name={title} saved={saved} onReset={() => stageRemoval(key)} {...words} />
      : <SettingOrigin kind="inherited" saved={saved} {...words} />;
  };
  /** What stands after the AI a row runs on. */
  const orderNotes = (key: ModelOrderKey, source: typeof table) => {
    const current = source.resolve(key);
    const follows = !!current && modelRuleId(current.key) !== modelRuleId(key);
    // The same row of a scope above needs no word here: the row's origin says whose it is.
    const inherited = follows && !sameRow(key, current) ? followsText(key, current.key, source) : undefined;
    const unavailable = current && !source.isDraft(current.key) ? current.base?.unavailable.length : 0;
    const deadline = current?.state !== 'normal' && current?.until
      ? t('models.endsOn', { date: formatCalendarDate(Date.parse(current.until), Date.now(), i18n.resolvedLanguage!) }) : undefined;
    // What is tried after the first AI, up to where it ends. A default goes no further than its own AIs, as its row says.
    const next = current ? source.continuation(key, current) : [], last = next.at(-1) ?? current;
    const after = [...new Set(next.map(each => defaultOrder(each.key) && !key.coordinator ? t('models.defaultShort') : orderSource(each.key, source))),
      ...(last?.fixed && !defaultOrder(last.key) ? [t('models.afterStop')] : [])];
    const fallback = current && [orderWords(current).fallback, ...after].filter(Boolean).join(' → ');
    return { follows, notes: [
      ...(inherited ? [{ text: inherited }] : []),
      ...(unavailable ? [{ text: t('models.unavailableCandidates', { count: unavailable }), warning: true }] : []),
      ...(fallback && !inherited ? [{ text: t('models.fallbackModels', { models: fallback }) }] : []),
      ...(deadline ? [{ text: deadline }] : []),
    ] };
  };
  const orderButton = (key: ModelOrderKey, title: string, source = table) =>
    <ModelOrderButton ruleKey={modelRuleId(key)} preview={preview(key, source)} {...orderNotes(key, source)}
      saved={scope ? joinNotes(orderNotes(key, savedTable).notes) : undefined}
      status={source.isDraft(key) ? t('models.draft') : undefined} label={t('models.editOrder', { name: title })}
      open={section === sectionOf(key) && same(target, key.target)} onClick={() => openOrder(key)} />;
  const stack = (key: ModelOrderKey, title: string, description: string) => (
    <div className="min-w-0">
      <ModelRow title={title} description={description} origin={orderOrigin(key, title)} order={orderButton(key, title)} open={section === sectionOf(key)}>
        <ModelRuleEditor rule={key} context={context} />
      </ModelRow>
    </div>
  );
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
      <form data-add-row className="row-inset flex min-w-0 flex-wrap items-end gap-2 py-2" onSubmit={(event) => {
        event.preventDefault();
        if (invalidName) return;
        const localWork = crypto.randomUUID();
        const draftKey = { kind: 'row', project: scope, work: nextDraftWork(editor.nextWork, drafts) } as const;
        const numbered = change({ key: draftKey, localWork, definition: { name: workName.trim(), description: '', parent, deleted: false } });
        const key = { ...draftKey, work: numbered?.newIds.get(localWork) ?? draftKey.work };
        expand(sectionOf(key));
        select(null);
        showDefinition(true);
        go({ key, field: 'description' });
        add(null);
        setName('');
      }}>
        <ModelRowNameField autoFocus value={workName} duplicate={duplicate} onChange={setName} />
        <div className="flex gap-2">
          <Button type="submit" variant="outline" disabled={invalidName}>{t('models.confirmAdd')}</Button>
          <Button type="button" variant="quiet" onClick={() => { add(null); setName(''); }}>{t('models.cancel')}</Button>
        </div>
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
    // Deleting the row looks as deleting an agent or a snippet does; dropping only its own order stays quiet.
    return <Button key={modelRuleId(key)} variant={key.kind === 'row' ? 'outline' : 'quiet'} type="button"
      className={cn('max-w-full text-start whitespace-normal', key.kind === 'row' && 'text-error')}
      onClick={() => stageRemoval(key)}>{text}</Button>;
  };
  const removalNote = (key: ModelRuleKey, definitionDeleted: boolean, canUndo = true) => {
    const id = modelRuleId(key);
    const undoAvailable = canUndo && removals.has(id);
    return <div className="flex items-center justify-between gap-x-2 text-xs text-muted">
      <span className="min-w-0">{t(definitionDeleted ? 'models.willDelete' : 'models.willClear')}</span>
      <Button variant="quiet" size="note" className={cn('touch-target -my-1.5 -me-2 shrink-0 [--touch-room-y:--spacing(4)]', !undoAvailable && 'invisible')} aria-hidden={!undoAvailable} disabled={!undoAvailable}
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
    const rowsUnder = [...groups.values()].reduce((sum, checks) => sum + 1 + checks.length, children.length);
    const childCount = t('models.childCount', { count: rowsUnder });
    const expanded = row.definition.deleted || !folded.has(work) || !!queryText;
    const definitionName = row.definition.name || t('models.name');
    // Every row opens the same panel: its order, then its folds, then what can be done with the row.
    const panel = (item: Target, title: string) => {
      const key = modelOrderKey(scope, work, item);
      const available = item ? [] : editor.targets.filter(({ target }) => target.kind === 'folder'
        ? !groups.has(target.folder) : !targets.has(JSON.stringify(target)));
      const defines = !item && own;
      const nests = defines && !row.definition.parent && !row.restore && adding?.parent !== work;
      const removals = [
        // An order the row itself resets needs no second press here. One past its end has only this one.
        ...(hasLocalOrder(key) && (item || !row.restore) && !overridden(key, own) && !resets(key, own) ? [key] : []),
        ...(defines && !row.restore ? [row.key] : []),
      ];
      return (
        <>
          <ModelRuleEditor key={modelRuleId(key)} rule={key} context={context}>
            {defines && <DefinitionFold open={definitionOpen} toggle={showDefinition}>
              <fieldset className="row-inset grid min-w-0 gap-3 pb-3" data-rule={modelRuleId(row.key)} disabled={!!row.restore}>
                <ModelRowNameField value={row.definition.name} duplicate={!row.restore && !!duplicateOf(row)} onChange={name =>
                  change({ ...row, definition: { ...row.definition, name } })} />
                <Description value={row.definition.description} update={description =>
                  change({ ...row, definition: { ...row.definition, description } })} />
              </fieldset>
            </DefinitionFold>}
          </ModelRuleEditor>
          {!!available.length && <SettingRow id={targetPick} layout="field" label={t('models.addTarget')}>
            <NativeSelect id={targetPick} variant="field" className="w-full min-w-0" value=""
              onChange={event => { select(available[Number(event.target.value)]!.target); fold(new Set([...folded].filter(id => id !== work))); }}>
              <option value="" disabled>{t('models.chooseTarget')}</option>
              {available.map(({ target }, index) => <option key={index} value={index}>
                {target.kind === 'folder' ? target.folder : [target.folder, target.check, checkText(target)].filter(Boolean).join(' › ')}
              </option>)}
            </NativeSelect>
          </SettingRow>}
          {(nests || !!removals.length) && <div className="row-inset flex flex-wrap items-center justify-between gap-2 py-2">
            {nests && <AddButton onClick={() => startRow(work)}>{t('models.addChild')}</AddButton>}
            <div className="ms-auto flex flex-wrap justify-end gap-2">{removals.map(each => removeButton(each, title))}</div>
          </div>}
        </>
      );
    };
    const targetRemoved = (item: NonNullable<Target>) =>
      row.definition.deleted || removesRule(drafts.get(modelRuleId(modelOrderKey(scope, work, item)))) && !resets(modelOrderKey(scope, work, item), own);
    const targetOpen = (item: NonNullable<Target>) => !targetRemoved(item) && active && same(target, item);
    const targetRow = (item: NonNullable<Target>) => {
      const title = orderTargetName(item);
      const key = modelOrderKey(scope, work, item);
      const removed = targetRemoved(item);
      const source = beforeRemoval.get(modelRuleId(row.definition.deleted ? row.key : key));
      return <ModelRow title={title} tag={t(item.kind === 'folder' ? 'models.checkCategory' : 'models.check')}
        description={item.kind === 'check' ? checkText(item) : undefined} origin={orderOrigin(key, title, own)}
        removal={resets(key, own) ? undefined : { active: removed, gone: true, note: removalNote(key, false, !row.definition.deleted) }}
        order={orderButton(key, title, removed ? source : undefined)} open={targetOpen(item)}>
        {panel(item, title)}
      </ModelRow>;
    };
    const cleared = removesRule(drafts.get(modelRuleId(order))) && !resets(order, own);
    const removed = row.definition.deleted || cleared;
    const removalKey = row.definition.deleted ? row.key : order;
    const source = removed ? beforeRemoval.get(modelRuleId(removalKey)) ?? table : table;
    return (
      <li key={row.localWork ?? work} className="row-lines min-w-0">
        <ModelRow title={definitionName} description={row.definition.description} origin={orderOrigin(order, definitionName, own)}
          order={orderButton(order, definitionName, source)}
          removal={resets(order, own) ? undefined : { active: removed, gone: row.definition.deleted, note: removalNote(removalKey, row.definition.deleted || own && !cleared,
            !row.definition.parent || !table.definition(row.definition.parent)?.definition.deleted) }}
          status={source.isDraft(row.key) && !source.isDraft(order) ? t('models.draft') : undefined}
          toggle={hasChildren && (
            // Says what it opens, so it is not taken for the mark at the row's end, which opens the row's own settings.
            <Button type="button" variant="quiet" size="small" className="gap-1 px-1.5 [--touch-room-y:--spacing(2)]"
              aria-expanded={expanded} aria-controls={`model-children-${work}`}
              aria-label={t(expanded ? 'models.fold' : 'models.unfold', { name: definitionName, children: childCount })}
              onClick={() => {
                const next = new Set(folded);
                if (expanded) next.add(work); else next.delete(work);
                fold(next);
              }} disabled={row.definition.deleted || !!queryText}>
              <TreeDisclosureChevron open={expanded} />
              {childCount}
            </Button>
          )} open={!removed && active && !target}>
          {panel(null, definitionName)}
        </ModelRow>
        {/* Where the child will stand, so it is there to finish whether or not its parent's own settings are open. */}
        {own && !row.definition.deleted && adding?.parent === work && <div className={SET_IN}>{addRow(work)}</div>}
        {hasChildren && (
          <ModelChildren id={`model-children-${work}`} hidden={!expanded}
            headed={!removed && active && !target}>
            {[...groups.keys()].sort((a, b) => a.localeCompare(b)).map(folder => {
              const category: FolderTarget = { kind: 'folder', folder };
              const checks = groups.get(folder)!;
              return <li key={folder} className="row-lines min-w-0">
                {targetRow(category)}
                {!!checks.length && <ModelChildren headed={targetOpen(category)}>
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
  const worksHeading = `${deletedHeading}-works`;
  return (
    <div ref={top} className="@container/model-table min-w-0 wrap-anywhere">
      <fieldset disabled={pending || uncertain || !writable || !!restoring} className="grid min-w-0 gap-8 border-0 p-0 [--model-value-width:max(10.5rem,40cqi)]">
        <div className="grid min-w-0 gap-2">
        <Button type="button" variant="ref" data-model-change-history className="gap-1.5 justify-self-end text-sm narrow:min-h-11"
          onClick={() => openChangeHistory(changeHistoryPlace({ kind: 'model-rule' }))}>
          <Icon name="changeHistory" className="size-3.5" />
          <span>{t('models.openHistory')}</span>
        </Button>
        <SettingList>
          {!scope && stack(modelOrderKey(null, null, null, true), t('agentSettings.coordinatorStack.title'), t('models.coordinatorHint'))}
          {stack(modelOrderKey(scope), t('models.default'), t('models.defaultHint'))}
        </SettingList>
        </div>
        <section aria-labelledby={worksHeading} className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-type-close">
            <h2 id={worksHeading} className={cn('m-0 min-w-0 flex-1 [word-break:auto-phrase]', SETTING_HEADING)}>{t('models.works')}</h2>
            <SearchInput value={filter} onSearch={setFilter} label={t('models.filter')}
              className="@max-xl/model-table:order-last @max-xl/model-table:w-full @xl/model-table:w-56" />
            <div className="flex items-center gap-2">
              {adding?.parent !== null && <AddButton onClick={() => startRow(null)}>{t('models.add')}</AddButton>}
              <Popover open={menu} onOpenChange={setMenu}>
                <PopoverTrigger asChild>
                  <Button type="button" variant="outline" size="icon" aria-label={t('models.actions')} aria-haspopup="menu">
                    <Icon name="more" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" collisionPadding={8} role="menu" aria-label={t('models.actions')}
                  onKeyDown={moveMenuFocus} pad="menu" className="w-max max-w-[calc(100dvw-16px)]">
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
            <FieldHint className="mt-0 basis-full">{t('models.worksHint')}</FieldHint>
          </div>
          {showDeleted && (
            <DeletedModelRows heading={deletedHeading} scope={scope} query={deleted} live={workById}
              close={() => setShowDeleted(false)} restore={restoreRow} error={restoreError}
              disabled={row => !!restoring || drafts.has(modelRuleId(row.key))} />
          )}
          <SettingList className="mt-2">
            {adding?.parent === null && addRow(null)}
            {topRows.length > 0 && <ul className="row-lines min-w-0 list-none p-0">
              {topRows.map(row => workBranch(row, matches(row)))}
            </ul>}
            {queryText && !topRows.length && <p className="row-inset py-3 text-sm text-muted">{t('models.noMatch')}</p>}
          </SettingList>
        </section>
      </fieldset>
      {actions &&
        createPortal(
          <>
            {dirty && (
              <div className="mb-2 grid max-h-[30dvh] gap-2 overflow-y-auto wrap-anywhere **:focus-inset">
                {batch && <Message size="band" tone="info" live className="rounded-box" title={batch.label} action={{
                  label: t('models.undoDelete'), disabled: pending || uncertain || !!restoring,
                  run: () => { undo(batch.stage); setBatch(undefined); },
                }} />}
                {!!removedProjects.size && <p className="text-sm text-muted">
                  {t('models.alsoClears', { names: new Intl.ListFormat(i18n.resolvedLanguage).format([...removedProjects]) })}
                </p>}
                {perRow ? [...drafts].map(([key, row]) => (
                  <ChangeReasonField key={key} label={rulePlace(row.key)} value={reasons.get(key) ?? ''}
                    disabled={pending || uncertain || !!restoring} onChange={(value) => setReasons(new Map(reasons).set(key, value))} />
                )) : <ChangeReasonField value={reason} onChange={setReason} disabled={pending || uncertain || !!restoring} />}
                {drafts.size > 1 && (
                  <label className="touch-target-y flex w-fit items-center gap-2 text-sm text-muted [--touch-room-y:--spacing(4)]">
                    <input type="checkbox" name="separate-reasons" disabled={pending || uncertain || !!restoring} checked={separate}
                      onChange={(event) => setSeparate(event.target.checked)} />
                    {t('models.separateReasons')}
                  </label>
                )}
              </div>
            )}
            {replacing && <span className="text-sm text-warn">{t('models.replacing')}</span>}
            <SettingsActions
              status={draftStatus({ saving: pending, silent: uncertain || !!failure, changed: [...[...drafts.values()].map(row => rulePlace(row.key)), ...naming ? [naming] : []] })}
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
              <Button variant="outline" disabled={!(dirty || naming) || pending || uncertain || !!restoring} onClick={discard}>
                {t('settings.discard')}
              </Button>
              <Button disabled={steady.disabled || pending || !!restoring || (!uncertain && (!(dirty || naming) || overLimit || !!conflict || failure?.kind === 'allocation'))} onClick={steady.press(() => void submit())}>
                {t(uncertain ? 'settings.server.checkSave' : 'settings.server.save')}
              </Button>
            </SettingsActions>
          </>,
          actions,
        )}
    </div>
  );
}
