import { useTranslation } from 'react-i18next';
import type { Snippet } from '@alpacawork/contract';
import { snippetLine } from '@/domain/snippets';
import { cn } from '@/lib/utils';

/** A snippet on one row, the input's list and Settings' alike: what calls it leads, in ink; a key's text follows it. */
export function SnippetFace({ snippet: { key, text } }: { snippet: Snippet }) {
  return <>
    {key !== null && <span dir="auto" className="max-w-[60%] flex-none truncate font-medium">{key}</span>}
    <span dir="auto" className={cn('min-w-0 flex-1 truncate', key !== null && 'text-muted')}>{snippetLine(text)}</span>
  </>;
}
/**
 * What the two lists show while the person has saved none: one snippet to try as it is or to save as theirs. It is
 * never stored, so there is none to delete, and it goes with the first snippet saved.
 */
export function useSnippetExample(): Snippet {
  const { t } = useTranslation('ui');
  return { id: 'example', key: 'review', text: t('input.snippetExample'), category: null };
}
