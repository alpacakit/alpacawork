import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { SNIPPET_LIMITS, SNIPPET_MARK, snippetKeySchema, type Snippet } from '@alpacawork/contract';
import { BackButton } from '@/components/ui/back-button';
import { Button } from '@/components/ui/button';
import { Field, FieldError, FieldHint } from '@/components/ui/field';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Loadable } from '@/components/ui/loadable';
import { Message } from '@/components/ui/message';
import { RegionSkeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { errorText } from '@/data/client';
import { useWriteDisabled } from '@/data/queries';
import { useDeleteSnippet, useSaveSnippet, useSnippets } from '@/data/snippets';
import { categoriesOf, findSnippets, snippetLine } from '@/domain/snippets';
import { useHoldReload } from '@/features/update/reload-holds';
import { notify } from '@/lib/notify';
import { cn } from '@/lib/utils';

type Draft = { before: Snippet | null; key: string; text: string; category: string };
/** The snippet being written. Kept while the settings are closed: closing them does not lose what was written. */
const useDraft = create<{ draft: Draft | null }>(() => ({ draft: null }));
const write = (draft: Draft | null) => useDraft.setState({ draft });
/** One way back at a time: taking it, or the next one, takes the last one away. */
const offerBack = (kind: 'info' | 'success', text: string, label: string, run: () => void) =>
  notify[kind](text, { id: 'snippet-undo', action: { label, run: () => { notify.dismiss('snippet-undo'); run(); } } });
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
          action={{ label: t('settings.snippets.add'), run: () => write(draftOf(null)) }} />}
    </Loadable>
  </div>;
}

function SnippetList({ list }: { list: Snippet[] }) {
  const { t } = useTranslation('panels');
  const [query, setQuery] = useState('');
  const found = findSnippets(list, query), categories = categoriesOf(list);
  return <>
    <FieldHint className="mt-0 mb-3">{t('settings.snippets.lead', { mark: SNIPPET_MARK })}</FieldHint>
    <div className="flex items-center gap-2">
      <div className="relative min-w-0 flex-1">
        <Icon name="search" aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-soft" />
        <Input aria-label={t('settings.snippets.search')} placeholder={t('settings.snippets.search')} className="pl-8" value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      <Button type="button" className="min-h-control-md flex-none px-3" onClick={() => write(draftOf(null))}>{t('settings.snippets.add')}</Button>
    </div>
    {!found.length && <Message tone="empty" icon="search" title={t('settings.snippets.noMatches')} />}
    {[...categories, null].map(category => {
      const own = found.filter(each => each.category === category);
      return own.length > 0 && <section key={category ?? ''} className="mt-5">
        {/* Without any category there is nothing to head. */}
        {categories.length > 0 && <h4 dir="auto" className="m-0 mb-1 text-sm font-semibold text-muted [overflow-wrap:anywhere]">{category ?? t('settings.snippets.uncategorized')}</h4>}
        <ul className="-mx-2 my-0 list-none p-0">{own.map(each => <li key={each.key}>
          <button type="button" data-snippet={each.key} onClick={() => write(draftOf(each))}
            className="grid min-h-control-md w-full cursor-pointer grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-x-3 rounded-sm px-2 py-2 text-start text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-muted narrow:min-h-14 narrow:grid-cols-[minmax(0,1fr)_auto]">
            <span dir="auto" className="truncate text-base font-medium"><span className="text-soft">{SNIPPET_MARK}</span>{each.key}</span>
            <span dir="auto" className="truncate text-sm text-muted narrow:col-start-1 narrow:row-start-2">{snippetLine(each.text)}</span>
            <Icon name="right" aria-hidden className="size-4 flex-none text-soft narrow:col-start-2 narrow:row-span-2 narrow:row-start-1" />
          </button>
        </li>)}</ul>
      </section>;
    })}
  </>;
}

function SnippetPage({ draft, list }: { draft: Draft; list: Snippet[] }) {
  const { t } = useTranslation('panels');
  const save = useSaveSnippet(), remove = useDeleteSnippet(), denied = useWriteDisabled();
  const [problem, setProblem] = useState<string | null>(null);
  const { before } = draft, opened = draftOf(before);
  const dirty = draft.key !== opened.key || draft.text !== opened.text || draft.category !== opened.category;
  useHoldReload(dirty);
  const change = (part: Partial<Draft>) => { setProblem(null); write({ ...draft, ...part }); };
  const category = draft.category.trim() || null, busy = save.isPending || remove.isPending;
  const fail = (error: unknown) => setProblem(errorText(error));
  const submit = () => {
    const key = draft.key.trim().replace(/^[;；]/, '');
    if (!key || !draft.text.trim()) return setProblem(t('settings.snippets.needed'));
    if (!snippetKeySchema.safeParse(key).success) return setProblem(t('settings.snippets.keyInvalid', { mark: SNIPPET_MARK }));
    const rest = { text: draft.text.trim(), category };
    save.mutateAsync({ before, change: before ? { key: before.key, ...rest, ...key !== before.key ? { newKey: key } : {} } : { key, ...rest } })
      .then(() => write(null), fail);
  };
  const leave = () => {
    write(null);
    if (dirty) offerBack('info', t('settings.snippets.discarded'), t('settings.snippets.undo'), () => write(draft));
  };
  const erase = (held: Snippet) => remove.mutateAsync(held).then(() => {
    write(null);
    offerBack('success', t('settings.snippets.deleted', { key: SNIPPET_MARK + held.key }), t('settings.snippets.undo'), () => {
      save.mutateAsync({ before: null, change: held }).catch(error => notify.failure(error, { about: 'restore snippet' }));
    });
  }, fail);
  return <form data-snippet-form onSubmit={event => { event.preventDefault(); if (!busy && !denied) submit(); }}>
    <BackButton label={t('settings.snippets.back')} className="-ms-2 mb-2" onClick={leave} />
    <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0 [&>[data-slot=field]]:m-0">
      <Field label={t('settings.snippets.key')} htmlFor="snippet-key" hint={t('settings.snippets.keyHint', { mark: SNIPPET_MARK })}>
        <div className="relative max-w-72">
          <span aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-base text-soft narrow:text-md">{SNIPPET_MARK}</span>
          <Input id="snippet-key" className="pl-5" autoCapitalize="none" spellCheck={false} autoFocus={!before && !draft.key} maxLength={SNIPPET_LIMITS.key + 1}
            value={draft.key} onChange={event => change({ key: event.target.value })} />
        </div>
      </Field>
      <Field label={t('settings.snippets.text')} htmlFor="snippet-text">
        <Textarea id="snippet-text" className="min-h-40 [field-sizing:content] max-h-[45dvh]" maxLength={SNIPPET_LIMITS.text} value={draft.text} onChange={event => change({ text: event.target.value })} />
      </Field>
      <Field label={t('settings.snippets.category')} htmlFor="snippet-category" optional>
        <Input id="snippet-category" className="max-w-72" maxLength={SNIPPET_LIMITS.category} placeholder={t('settings.snippets.categoryPlaceholder')}
          value={draft.category} onChange={event => change({ category: event.target.value })} />
        {categoriesOf(list).length > 0 && <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('settings.snippets.category')}>
          {categoriesOf(list).map(name => <button key={name} type="button" dir="auto" aria-pressed={category === name} onClick={() => change({ category: category === name ? '' : name })}
            className={cn('max-w-full cursor-pointer truncate rounded-full border border-line px-2.5 py-1 text-sm text-muted hover:bg-hover pointer-coarse:min-h-10', category === name && 'border-muted bg-hover text-ink')}>{name}</button>)}
        </div>}
      </Field>
    </fieldset>
    {problem && <FieldError className="mt-4">{problem}</FieldError>}
    <div className="mt-6 flex items-center gap-2">
      <Button type="submit" className="min-h-control-md px-4" disabled={busy || denied}>{t('settings.snippets.save')}</Button>
      {before && <Button type="button" variant="ghost" className="ml-auto min-h-control-md text-warn" disabled={busy || denied} onClick={() => erase(before)}>{t('settings.snippets.delete')}</Button>}
    </div>
  </form>;
}
