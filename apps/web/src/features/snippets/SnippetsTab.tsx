import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { SNIPPET_LIMITS, SNIPPET_MARK, snippetKeySchema, snippetSchema, withoutMark, type Snippet } from '@alpacawork/contract';
import { BackButton } from '@/components/ui/back-button';
import { Button } from '@/components/ui/button';
import { Field, FieldError, FieldHint } from '@/components/ui/field';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Loadable } from '@/components/ui/loadable';
import { Message } from '@/components/ui/message';
import { RegionSkeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { SETTING_ROW } from '@/components/settings/SettingRow';
import { SettingSection } from '@/components/settings/SettingSection';
import { ApiError, errorText } from '@/data/client';
import { useWriteDisabled } from '@/data/queries';
import { useDeleteSnippet, useSaveSnippet, useSnippets } from '@/data/snippets';
import { categoriesOf, findSnippets, snippetLine } from '@/domain/snippets';
import { useHoldReload } from '@/features/update/reload-holds';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';

type Draft = { before: Snippet | null; key: string; text: string; category: string };
/** The snippet being written. Kept while the settings are closed: closing them does not lose what was written. */
const useDraft = create<{ draft: Draft | null; query: string; left: string | null }>(() => ({ draft: null, query: '', left: null }));
const write = (draft: Draft | null) => useDraft.setState({ draft });
const DISCARDED = 'snippet-discarded', DELETED = 'snippet-deleted';
/** Opens a snippet's page. What an earlier page discarded can no longer come back over it. */
const openPage = (snippet: Snippet | null) => {
  notify.dismiss(DISCARDED);
  useDraft.setState({ draft: draftOf(snippet), left: snippet?.key ?? null });
};
/** A way back, gone once it is taken. */
const offerBack = (id: string, kind: 'info' | 'success', text: string, label: string, run: () => void) =>
  notify[kind](text, { id, action: { label, run: () => { notify.dismiss(id); run(); } } });
const draftOf = (snippet: Snippet | null): Draft =>
  ({ before: snippet, key: snippet?.key ?? '', text: snippet?.text ?? '', category: snippet?.category ?? '' });

/** The snippets in Settings: a list by category, each row opening its own page, where it is written, saved or deleted. */
export function SnippetsTab() {
  const { t } = useTranslation('panels');
  const snippets = useSnippets(), draft = useDraft(state => state.draft);
  return <div data-settings-snippets>
    <Loadable query={snippets} skeleton={<RegionSkeleton shape="rows" rows={4} />} empty={null} unwrapped>
      {({ snippets: list }) => draft ? <SnippetPage draft={draft} list={list} />
        : list.length ? <SnippetList list={list} />
        : <Message tone="empty" title={t('settings.snippets.none')} description={t('settings.snippets.lead', { mark: SNIPPET_MARK })}
          action={{ label: t('settings.snippets.add'), run: () => openPage(null) }} />}
    </Loadable>
  </div>;
}

function SnippetList({ list }: { list: Snippet[] }) {
  const { t } = useTranslation('panels');
  const query = useDraft(state => state.query), left = useDraft(state => state.left);
  const root = useRef<HTMLDivElement>(null);
  // Back from a snippet's page, the list is where it was left: at that snippet, focused.
  useEffect(() => {
    const row = left === null ? null : root.current?.querySelector<HTMLElement>(`[data-snippet="${CSS.escape(left)}"]`);
    row?.scrollIntoView({ block: 'center' });
    row?.focus({ preventScroll: true });
    useDraft.setState({ left: null });
  }, []);
  const found = findSnippets(list, query), categories = categoriesOf(list);
  return <div ref={root}>
    <FieldHint className="mt-0 mb-3">{t('settings.snippets.lead', { mark: SNIPPET_MARK })}</FieldHint>
    <div className="flex items-center gap-2">
      <div className="relative min-w-0 flex-1">
        <Icon name="search" aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-soft" />
        <Input aria-label={t('settings.snippets.search')} placeholder={t('settings.snippets.search')} className="pl-8" value={query} onChange={event => useDraft.setState({ query: event.target.value })} />
      </div>
      <Button type="button" className="min-h-control-md flex-none px-3" onClick={() => openPage(null)}>{t('settings.snippets.add')}</Button>
    </div>
    {!found.length && <Message tone="empty" icon="search" title={t('settings.snippets.noMatches')} />}
    {[...categories, null].map(category => {
      const own = found.filter(each => each.category === category);
      return own.length > 0 && <Section key={category ?? ''} title={categories.length ? category ?? t('settings.snippets.uncategorized') : null}>
        <ul className="m-0 list-none p-0">{own.map(each => <li key={each.key} className={cn(SETTING_ROW, 'py-0 narrow:min-h-0')}>
          <button type="button" data-snippet={each.key} onClick={() => openPage(each)}
            className="-mx-2 grid min-h-13 w-[calc(100%+1rem)] cursor-pointer grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-x-3 rounded-sm px-2 py-2 text-start text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-muted narrow:min-h-16 narrow:grid-cols-[minmax(0,1fr)_auto]">
            <span dir="auto" className="truncate text-base"><span className="text-soft">{SNIPPET_MARK}</span>{each.key}</span>
            <span dir="auto" className="truncate text-sm text-muted narrow:col-start-1 narrow:row-start-2">{snippetLine(each.text)}</span>
            <Icon name="right" aria-hidden className="size-4 flex-none text-soft narrow:col-start-2 narrow:row-span-2 narrow:row-start-1" />
          </button>
        </li>)}</ul>
      </Section>;
    })}
  </div>;
}
/** One category's rows under its name; without any category there is nothing to head. */
function Section({ title, children }: { title: string | null; children: ReactNode }) {
  const id = useId();
  return <div className="mt-6">{title === null ? children : <SettingSection id={id} title={title}>{children}</SettingSection>}</div>;
}

function SnippetPage({ draft, list }: { draft: Draft; list: Snippet[] }) {
  const { t } = useTranslation('panels');
  const save = useSaveSnippet(), remove = useDeleteSnippet(), denied = useWriteDisabled();
  const [problem, setProblem] = useState<{ at: 'key' | 'text' | 'form'; text: string } | null>(null);
  const { before } = draft, opened = draftOf(before);
  const dirty = draft.key !== opened.key || draft.text !== opened.text || draft.category !== opened.category;
  useHoldReload(dirty);
  const change = (part: Partial<Draft>) => { setProblem(null); write({ ...draft, ...part }); };
  const category = draft.category.trim() || null, busy = save.isPending || remove.isPending;
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => { form.current?.scrollIntoView({ block: 'nearest' }); }, []);
  const fail = (error: unknown) => {
    const kind = error instanceof ApiError ? error.reason?.kind : undefined;
    // Changed elsewhere meanwhile: what is written stays, and saving again goes over it as it is now.
    if (kind === 'snippets_changed') {
      // Refused by this screen's own comparison, the refusal carries the snippet as it is (null: deleted); by the server, only that the list moved.
      const { detail } = error as ApiError, now = snippetSchema.nullable().safeParse(detail);
      if (now.success) write({ ...draft, before: now.data });
      return setProblem({ at: 'form', text: t('settings.snippets.changedElsewhere') });
    }
    setProblem({ at: kind === 'snippet_key_taken' ? 'key' : 'form', text: errorText(error) });
  };
  const fieldProblem = (at: 'key' | 'text') => problem?.at === at && <FieldError className="mt-0">{problem.text}</FieldError>;
  const submit = () => {
    const key = draft.key.trim();
    if (!key) return setProblem({ at: 'key', text: t('settings.snippets.keyNeeded') });
    if (!snippetKeySchema.safeParse(key).success) return setProblem({ at: 'key', text: t('settings.snippets.keyInvalid') });
    if (!draft.text.trim()) return setProblem({ at: 'text', text: t('settings.snippets.textNeeded') });
    const rest = { text: draft.text, category };
    save.mutateAsync({ before, change: before ? { key: before.key, ...rest, ...key !== before.key ? { newKey: key } : {} } : { key, ...rest } })
      .then(() => write(null), fail);
  };
  const leave = () => {
    write(null);
    if (dirty) offerBack(DISCARDED, 'info', t('settings.snippets.discarded'), t('settings.snippets.undo'), () => write(draft));
  };
  const erase = (held: Snippet) => remove.mutateAsync(held).then(() => {
    write(null);
    offerBack(DELETED, 'success', t('settings.snippets.deleted', { key: SNIPPET_MARK + held.key }), t('settings.snippets.undo'), () => {
      save.mutateAsync({ before: null, change: held }).catch(error => notify.failure(error, { about: 'restore snippet' }));
    });
  }, fail);
  return <form ref={form} data-snippet-form onSubmit={event => { event.preventDefault(); if (!busy && !denied) submit(); }}>
    <BackButton type="button" label={t('settings.snippets.back')} className="-ms-2 mb-2" onClick={leave} />
    <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0 [&>[data-slot=field]]:m-0">
      <Field label={t('settings.snippets.key')} htmlFor="snippet-key" hint={t('settings.snippets.keyHint', { mark: SNIPPET_MARK })}>
        <div className="relative max-w-72">
          <span aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-base text-soft narrow:text-md">{SNIPPET_MARK}</span>
          <Input id="snippet-key" className="pl-5" autoCapitalize="none" spellCheck={false} autoFocus={!before && !draft.key} maxLength={SNIPPET_LIMITS.key} aria-invalid={problem?.at === 'key'}
            value={draft.key} onChange={event => change({ key: withoutMark(event.target.value) })} />
        </div>
        {fieldProblem('key')}
      </Field>
      <Field label={t('settings.snippets.text')} htmlFor="snippet-text">
        <Textarea id="snippet-text" className="min-h-40 [field-sizing:content] max-h-[45dvh]" aria-invalid={problem?.at === 'text'} maxLength={SNIPPET_LIMITS.text} value={draft.text} onChange={event => change({ text: event.target.value })} />
        {fieldProblem('text')}
      </Field>
      <Field label={t('settings.snippets.category')} htmlFor="snippet-category" optional>
        <Input id="snippet-category" className="max-w-72" maxLength={SNIPPET_LIMITS.category} placeholder={t('settings.snippets.categoryPlaceholder')}
          value={draft.category} onChange={event => change({ category: event.target.value })} />
        {categoriesOf(list).length > 0 && <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('settings.snippets.category')}>
          {categoriesOf(list).map(name => <button key={name} type="button" dir="auto" aria-pressed={category === name} onClick={() => change({ category: category === name ? '' : name })}
            className={cn('max-w-full cursor-pointer truncate rounded-sm border border-line px-2 py-1 text-sm text-muted hover:bg-hover pointer-coarse:min-h-10', category === name && 'border-muted bg-hover text-ink')}>{name}</button>)}
        </div>}
      </Field>
    </fieldset>
    {problem?.at === 'form' && <FieldError className="mt-4">{problem.text}</FieldError>}
    <div className="mt-6 flex items-center gap-2">
      <Button type="submit" className="min-h-control-md px-4" disabled={busy || denied}>{t('settings.snippets.save')}</Button>
      {before && <Button type="button" variant="ghost" className="ml-auto min-h-control-md text-warn" disabled={busy || denied} onClick={() => erase(before)}>{t('settings.snippets.delete')}</Button>}
    </div>
  </form>;
}
