import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { snippetLine, type Snippet } from '@alpacawork/contract';
import { cn } from '@/lib/utils';

export const SNIPPET_COLUMNS = 'grid-cols-[fit-content(9rem)_minmax(0,1fr)_auto]';

/**
 * A snippet on one row, the input's list and Settings' alike: what calls it leads, in ink. Two cells of the row's grid:
 * the texts of keyed ones line up, and one without a key takes both. A new one has its dot right after what leads it.
 */
export function SnippetFace({ snippet, shown }: { snippet: Snippet; shown: (id: string) => void }) {
  const { key, text } = snippet, line = snippetLine(text);
  return <>
    <span className={cn('flex min-w-0 items-center gap-2', key === null && 'col-span-2')}>
      <span dir="auto" className={cn('min-w-0 truncate', key !== null && 'font-medium')}>{key ?? line}</span>
      <NewMark snippet={snippet} shown={shown} />
    </span>
    {key !== null && <span dir="auto" className="min-w-0 truncate text-muted">{line}</span>}
  </>;
}
/** How long a new row stays in sight before it counts as seen. */
const SEEN_AFTER_MS = 1000;
/**
 * The dot of a snippet an AI added that no list has shown yet. It says when it comes into sight
 * and stays a moment (`shown`): a row scrolled out of a long list, or passed over while typing, is not seen.
 */
function NewMark({ snippet: { id, unseen }, shown }: { snippet: Snippet; shown: (id: string) => void }) {
  const { t } = useTranslation('ui');
  const dot = useRef<HTMLSpanElement>(null), said = useRef(shown);
  said.current = shown;
  useEffect(() => {
    const at = dot.current;
    if (!at) return;
    let held: ReturnType<typeof setTimeout> | undefined, sight: IntersectionObserver | undefined;
    const seen = () => { held = setTimeout(() => { sight?.disconnect(); said.current(id); }, SEEN_AFTER_MS); };
    if (typeof IntersectionObserver === 'undefined') seen();
    else {
      sight = new IntersectionObserver(entries => { clearTimeout(held); if (entries.at(-1)?.isIntersecting) seen(); });
      sight.observe(at);
    }
    return () => { clearTimeout(held); sight?.disconnect(); };
  }, [id, unseen]);
  return unseen && <span ref={dot} data-snippet-new className="relative size-1.5 flex-none rounded-full bg-accent">
    <span className="sr-only"> {t('input.snippetNew')}</span></span>;
}
/**
 * What the two lists show while the person has saved none: one snippet to try as it is or to save as theirs. It is
 * never stored, so there is none to delete, and it goes with the first snippet saved.
 */
export function useSnippetExample(): Snippet {
  const { t } = useTranslation('ui');
  return { id: 'example', key: 'review', text: t('input.snippetExample'), category: null };
}
