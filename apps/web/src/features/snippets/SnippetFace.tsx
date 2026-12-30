import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { snippetLine, type Snippet } from '@alpacawork/contract';
import { readInk } from '@/components/ui/new-mark';
import { Tag } from '@/components/ui/tag';
import { cn } from '@/lib/utils';

export const SNIPPET_COLUMNS = 'grid-cols-[fit-content(9rem)_minmax(0,1fr)_auto]';

/**
 * A snippet's words, in the input's list and Settings' alike: what calls it leads, in ink. In a grid row they are two
 * cells: the texts of keyed ones line up, and one without a key takes both. A new one is unread (readInk): its words are
 * bold and in ink; once seen, its text steps back and its key keeps leading. `wraps`: its words run on to a second line,
 * the two look as a setting's name and the hint under it do, and its category stands beside what leads, or under it
 * where there is no room.
 */
export function SnippetFace({ snippet, shown, wraps = false }: { snippet: Snippet; shown: (id: string) => void; wraps?: boolean }) {
  const { key, text, category, unseen } = snippet, line = snippetLine(text), face = useSeen(snippet, shown), { t } = useTranslation('ui');
  const words = wraps ? 'line-clamp-2 text-pretty wrap-anywhere' : 'truncate';
  const lead = <span ref={face} dir="auto" data-snippet-new={unseen || undefined}
    className={cn('min-w-0', words, key === null && 'col-span-2', unseen || key === null && !wraps ? readInk(!!unseen) : !wraps && 'font-medium')}>
    {key ?? line}{unseen && <span className="sr-only"> {t('input.snippetNew')}</span>}</span>;
  return <>
    {wraps ? <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">{lead}
      {category !== null && <Tag dir="auto" data-snippet-category title={category} className="max-w-full min-w-0"><span className="min-w-0 truncate">{category}</span></Tag>}
    </span> : lead}
    {key !== null && <span dir="auto" className={cn('min-w-0', words, wraps && 'mt-type-close text-sm', readInk(!!unseen))}>{line}</span>}
  </>;
}
/** How long a new row stays in sight before it counts as seen. */
const SEEN_AFTER_MS = 1000;
/**
 * Watches the row of a snippet an AI added that no list has shown yet, and says when it has come into sight
 * and stayed a moment (`shown`): a row scrolled out of a long list, or passed over while typing, is not seen.
 */
function useSeen({ id, unseen }: Snippet, shown: (id: string) => void) {
  const face = useRef<HTMLSpanElement>(null), said = useRef(shown);
  said.current = shown;
  useEffect(() => {
    const at = face.current;
    if (!at || !unseen) return;
    let held: ReturnType<typeof setTimeout> | undefined, sight: IntersectionObserver | undefined;
    const seen = () => { held = setTimeout(() => { sight?.disconnect(); said.current(id); }, SEEN_AFTER_MS); };
    if (typeof IntersectionObserver === 'undefined') seen();
    else {
      sight = new IntersectionObserver(entries => { clearTimeout(held); if (entries.at(-1)?.isIntersecting) seen(); });
      sight.observe(at);
    }
    return () => { clearTimeout(held); sight?.disconnect(); };
  }, [id, unseen]);
  return face;
}
/**
 * What the two lists show while the person has saved none: one snippet to try as it is or to save as theirs. It is
 * never stored, so there is none to delete, and it goes with the first snippet saved.
 */
export function useSnippetExample(): Snippet {
  const { t } = useTranslation('ui');
  return { id: 'example', key: 'review', text: t('input.snippetExample'), category: null };
}
