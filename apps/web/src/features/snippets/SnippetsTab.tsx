import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { SNIPPET_LIMITS, SNIPPET_MARK, searchSnippets, snippetKeySchema, snippetLine, snippetSchema, withoutMark, type Snippet } from '@alpacawork/contract';
import { AiAddedMark, AiAddedNote } from '@/components/ui/ai-added-mark';
import { useOpeningState } from '@/components/ui/opened-place';
import { BackButton } from '@/components/ui/back-button';
import { Button } from '@/components/ui/button';
import { SettingsActions, useDraftStatus } from '@/components/settings/SettingsActions';
import { Field, FieldError } from '@/components/ui/field';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Loadable, ReadFailure, useReadFailure } from '@/components/ui/loadable';
import { Message } from '@/components/ui/message';
import { RegionSkeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { SettingLinkRow } from '@/components/settings/SettingLinkRow';
import { SettingList } from '@/components/settings/SettingList';
import { AddButton } from '@/components/settings/AddButton';
import { SettingPlaceholder } from '@/components/settings/SettingPlaceholder';
import { SettingSection } from '@/components/settings/SettingSection';
import { ApiError, errorText } from '@/data/client';
import { useWriteDisabled } from '@/data/queries';
import { useDeleteSnippet, useSaveSnippet, useSnippetMarks, useSnippets } from '@/data/snippets';
import { categoriesOf, inUseOrder, restoredSnippet } from '@/domain/snippets';
import { useHoldReload } from '@/features/update/reload-holds';
import { useSettingsDraft, useSettingsLeave } from '@/features/panels/settings-leave';
import { notify, offerBack } from '@/lib/notify';
import { cn } from '@/lib/utils';
import { SnippetFace, useSnippetExample } from './SnippetFace';

type Words = { key: string; text: string; category: string };
/** `before` is the snippet as it was read (null: a new one), `opened` what its page began with. */
type Draft = { before: Snippet | null; opened: Words; now: Words };
/** The snippet being written and the list position to return to. */
const useDraft = create<{ draft: Draft | null; query: string; left: string | null }>(() => ({ draft: null, query: '', left: null }));
const write = (draft: Draft | null) => useDraft.setState({ draft });
/** Whether a snippet's page stands in place of the list. */
export const useSnippetEditing = () => useDraft(state => state.draft !== null);
const DELETED = 'snippet-deleted';
const wordsOf = (snippet: Snippet | null): Words => ({ key: snippet?.key ?? '', text: snippet?.text ?? '', category: snippet?.category ?? '' });
/** Opens a snippet's page or starts a new one from `words`. */
const openPage = (before: Snippet | null, words = wordsOf(before)) => {
  useDraft.setState({ draft: { before, opened: words, now: words }, left: before?.id ?? null });
};

/** The snippets in Settings: a list by category, each row opening its own page, where it is written, saved or deleted. */
export function SnippetsTab({ actions }: { actions: HTMLElement | null }) {
  const snippets = useSnippets(), draft = useDraft(state => state.draft);
  const failure = useReadFailure(snippets);
  const { t } = useTranslation('panels');
  return <div data-settings-snippets>
    {snippets.data === undefined && failure.failed ? <ReadFailure what={t('settings.snippets.loadError')} error={failure.error} retry={failure.retry} />
      : <Loadable query={snippets} skeleton={<SettingPlaceholder><RegionSkeleton shape="settingRows" rows={4} /></SettingPlaceholder>} empty={null} unwrapped>
        {({ snippets: list }) => draft ? <SnippetPage draft={draft} list={list} actions={actions} /> : <SnippetList list={list} />}
      </Loadable>}
  </div>;
}

function SnippetList({ list }: { list: Snippet[] }) {
  const { t } = useTranslation('panels');
  const query = useDraft(state => state.query), left = useDraft(state => state.left), example = useSnippetExample();
  const root = useRef<HTMLDivElement>(null);
  // Back from a snippet's page, the list is where it was left, or at what was saved: at that snippet, focused.
  const shown = useOpeningState() === 'shown';
  useEffect(() => {
    if (!shown) return;
    const row = left === null ? null : root.current?.querySelector<HTMLElement>(`[data-snippet="${CSS.escape(left)}"]`);
    row?.scrollIntoView({ block: 'center' });
    row?.focus({ preventScroll: true });
    useDraft.setState({ left: null });
  }, [shown]);
  const found = inUseOrder(searchSnippets(list, query)), categories = categoriesOf(list);
  // The new snippets that came into sight here are seen once the list closes, as in the input's list.
  const marks = useSnippetMarks();
  const groups = [...categories, null].map(category => ({ category, own: found.filter(each => each.category === category) }))
    .filter(group => group.own.length > 0);
  const row = (each: Snippet, open = () => openPage(each)) => <SnippetRow key={each.id} snippet={each} open={open} shown={marks.shown} />;
  return <div ref={root}>
    <div className="mb-6 flex items-center gap-2">
      {list.length > 0 && <div className="relative min-w-0 flex-1">
        <Icon name="search" aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-soft" />
        <Input aria-label={t('settings.snippets.search')} placeholder={t('settings.snippets.searchPlaceholder')} className="pl-8" value={query} onChange={event => useDraft.setState({ query: event.target.value })} />
      </div>}
      <AddButton data-add-snippet className="ms-auto" aria-label={t('settings.snippets.add')} onClick={() => openPage(null)}>
        {t('settings.snippets.addShort')}</AddButton>
    </div>
    {list.length === 0 && <SettingSection id="snippet-example" title={t('settings.snippets.example')} note={t('settings.snippets.exampleNote')} spaced>
      <Rows>{row(example, () => openPage(null, wordsOf(example)))}</Rows>
    </SettingSection>}
    {list.length > 0 && !found.length && <Message tone="empty" icon="search" title={t('settings.snippets.noMatches')} />}
    {/* Without any category there is nothing to head. */}
    {groups.map(({ category, own }, at) => categories.length === 0 ? <Rows key="">{own.map(each => row(each))}</Rows>
      : <SettingSection key={category ?? ''} id={`snippet-category-${at}`} title={category ?? t('settings.snippets.uncategorized')} spaced>
        <Rows>{own.map(each => row(each))}</Rows>
      </SettingSection>)}
  </div>;
}
/** One category's snippets. */
function Rows({ children }: { children: ReactNode }) {
  return <SettingList as="ul">{children}</SettingList>;
}
/**
 * The key's column is one width in every category, so all texts start on one line down the page; in a narrow list the
 * text stands under its key. With no control in it, a row on a computer is lower than a setting's.
 */
function SnippetRow({ snippet, open, shown }: { snippet: Snippet; open: () => void; shown: (id: string) => void }) {
  return <li>
    <SettingLinkRow data-snippet={snippet.id} onClick={open} end={snippet.auto && <AiAddedMark />}
      className="min-h-10 pointer-coarse:min-h-11 focus:[--row-ground:var(--hover)]">
      <span className="grid min-w-0 flex-1 grid-cols-[7.5rem_minmax(0,1fr)] items-baseline gap-x-3 @max-[32rem]/setting-list:flex @max-[32rem]/setting-list:flex-col @max-[32rem]/setting-list:items-stretch">
        <SnippetFace snippet={snippet} shown={shown} wraps />
      </span>
    </SettingLinkRow>
  </li>;
}

function SnippetPage({ draft, list, actions }: { draft: Draft; list: Snippet[]; actions: HTMLElement | null }) {
  const { t } = useTranslation('panels');
  const { t: tt } = useTranslation();
  const save = useSaveSnippet(), remove = useDeleteSnippet(), denied = useWriteDisabled();
  const [problem, setProblem] = useState<{ at: 'key' | 'text' | 'form'; text: string } | null>(null);
  const { before, opened, now } = draft;
  const changed = (['text', 'key', 'category'] as const).filter(part => now[part] !== opened[part]), dirty = changed.length > 0;
  const status = useDraftStatus();
  useHoldReload(dirty);
  const change = (part: Partial<Words>) => { setProblem(null); write({ ...draft, now: { ...now, ...part } }); };
  const categories = categoriesOf(list), category = now.category.trim() || null, busy = save.isPending || remove.isPending;
  const form = useRef<HTMLFormElement>(null);
  const formId = useId();
  const leave = useSettingsLeave()!.leave;
  useSettingsDraft({ dirty, busy, tabs: ['snippets'], discard: () => write(null) });
  useEffect(() => { form.current?.closest('[data-slot="settings-body"]')?.scrollTo(0, 0); }, []);
  useEffect(() => { if (problem && problem.at !== 'form') document.getElementById(`snippet-${problem.at}`)?.focus(); }, [problem]);
  const fail = (error: unknown, saving = true) => {
    const kind = error instanceof ApiError ? error.reason?.kind : undefined;
    // Changed elsewhere meanwhile: what is written stays, and saving again goes over it as it is now.
    if (kind === 'snippets_changed') {
      // Refused by this screen's own comparison, the refusal carries the snippet as it is (null: deleted); by the server, only that the list moved.
      const held = snippetSchema.nullable().safeParse((error as ApiError).detail);
      if (held.success) write({ ...draft, before: held.data, opened: wordsOf(held.data) });
      return setProblem({ at: 'form', text: saving ? t('settings.snippets.changedElsewhere') : errorText(error) });
    }
    setProblem({ at: kind === 'snippet_key_taken' ? 'key' : 'form', text: errorText(error) });
  };
  const fieldProblem = (at: 'key' | 'text') => problem?.at === at && <FieldError className="mt-0">{problem.text}</FieldError>;
  const submit = () => {
    const key = now.key.trim() || null;
    if (!now.text.trim()) return setProblem({ at: 'text', text: t('settings.snippets.textNeeded') });
    if (key !== null && !snippetKeySchema.safeParse(key).success) return setProblem({ at: 'key', text: t('settings.snippets.keyInvalid') });
    save.mutateAsync({ before, change: { key, text: now.text, category } }).then(({ snippets }) => {
      // Back at the list, at what was saved; a search that would hide it is over.
      const saved = snippets.find(each => each.id === before?.id) ?? snippets.at(-1)!;
      useDraft.setState(({ query }) => ({ draft: null, left: saved.id, query: searchSnippets([saved], query).length ? query : '' }));
      notify.success(t('settings.snippets.saved'));
    }, error => fail(error));
  };
  const erase = (held: Snippet) => remove.mutateAsync(held).then(() => {
    write(null);
    const again = restoredSnippet(held), name = held.key ?? snippetLine(held.text);
    offerBack(DELETED, 'success', t('settings.snippets.deleted', { name: name.length > 30 ? `${name.slice(0, 29)}…` : name }), t('settings.snippets.undo'), () => {
      save.mutateAsync({ before: null, change: again }).catch(error => notify.failure(error, { about: 'restore snippet' }));
    });
  }, error => fail(error, false));
  return <form id={formId} ref={form} data-snippet-form onSubmit={event => { event.preventDefault(); if (!busy && !denied && (dirty || !before)) submit(); }}>
    <div className={cn('flex min-w-0 items-center gap-2', before?.auto ? 'mb-1' : 'mb-4')}>
      <BackButton type="button" data-snippet-back label={tt('dialog.back')} className="-ms-2 pl-0.5" onClick={() => leave(() => write(null))} />
      <h2 className="m-0 min-w-0 text-base font-semibold">{t(before ? 'settings.snippets.edit' : 'settings.snippets.add')}</h2>
    </div>
    {before?.auto && <AiAddedNote className="mt-0 mb-4 text-sm text-soft" />}
    <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0">
      <Field label={t('settings.snippets.text')} htmlFor="snippet-text" hint={t('settings.snippets.textHint', { open: '{{', close: '}}' })}>
        <Textarea id="snippet-text" className="min-h-32 [field-sizing:content] max-h-[45dvh]" autoFocus={!before && !now.text} aria-invalid={problem?.at === 'text'} maxLength={SNIPPET_LIMITS.text} value={now.text} onChange={event => change({ text: event.target.value })} />
        {fieldProblem('text')}
      </Field>
      <Field label={t('settings.snippets.key')} htmlFor="snippet-key" optional hint={t('settings.snippets.keyHint', { mark: SNIPPET_MARK })}>
        <div className="relative max-w-72 narrow:max-w-none">
          <span aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-base text-soft narrow:text-md">{SNIPPET_MARK}</span>
          <Input id="snippet-key" className="pl-5" autoCapitalize="none" spellCheck={false} maxLength={SNIPPET_LIMITS.key} aria-invalid={problem?.at === 'key'}
            value={now.key} onChange={event => change({ key: withoutMark(event.target.value) })} />
        </div>
        {fieldProblem('key')}
      </Field>
      <Field label={t('settings.snippets.category')} htmlFor="snippet-category" optional>
        {categories.length > 0 && <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('settings.snippets.category')}>
          {categories.map(name => <Button key={name} type="button" variant="outline" size="small" dir="auto" aria-pressed={category === name}
            onClick={() => change({ category: category === name ? '' : name })} className="max-w-full min-w-0"><span className="block truncate">{name}</span></Button>)}
        </div>}
        <Input id="snippet-category" className="max-w-72 narrow:max-w-none" maxLength={SNIPPET_LIMITS.category} placeholder={categories.length ? t('settings.snippets.categoryPlaceholder') : undefined}
          value={now.category} onChange={event => change({ category: event.target.value })} />
      </Field>
    </fieldset>
    {actions && createPortal(<div data-snippet-save>
      {/* A new one with nothing written is not saved yet, and there is nothing to say of it. */}
      <SettingsActions status={status({ saving: save.isPending, silent: problem?.at === 'form' || !before && !dirty, changed: changed.map(part => t(`settings.snippets.${part}`)) })}
        issues={problem?.at === 'form' && <FieldError className="w-full">{problem.text}</FieldError>}>
        <Button type="button" variant="outline" disabled={!dirty || busy} onClick={() => { setProblem(null); write({ ...draft, now: opened }); }}>{t('settings.discard')}</Button>
        <Button type="submit" form={formId} disabled={busy || denied || !dirty && !!before}>{t('settings.server.save')}</Button>
      </SettingsActions>
    </div>, actions)}
    {before && <Button type="button" variant="outline" data-delete-snippet className="mt-8 text-error" disabled={busy || denied}
      onClick={() => erase(before)}>{t('settings.snippets.delete')}</Button>}
  </form>;
}
