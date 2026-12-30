import type { MouseEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { cn } from '@/lib/utils';

/** What the scope above holds, as the line under an overridden setting says it; a value the control shows already is not repeated. `source`: whose it is, null for the global settings. */
export function useAboveWords() {
  const { t } = useTranslation('panels');
  return (source: string | null, value: string, same: boolean) => source === null
    ? same ? t('settings.origin.globalSame') : t('settings.origin.global', { value })
    : same ? t('settings.origin.sourceSame', { source }) : t('settings.origin.source', { source, value });
}

/**
 * Words kept unseen in a one-cell grid, for the room they take there: what stands with them in the cell can change without moving what is under it.
 */
export const HeldWords = ({ className, children }: { className?: string; children: ReactNode }) =>
  <span aria-hidden className={cn('invisible col-start-1 row-start-1', className)}>{children}</span>;

/** `over`: every wording the line may take while the setting is the project's own. Kept unseen under what it says, they hold its height, so nothing under it moves when it changes. */
type Origin =
  /**
   * The project's own value stands over the one above. `above` says that one; `name` is the setting's, for Reset to be told apart.
   */
  | { kind: 'own'; above: string; over?: string[]; name: string; focusId?: string; onReset?: () => void }
  /** The value of a project above. One of the global settings needs no line: that is where a setting starts. */
  | { kind: 'inherited'; project: string; over?: string[] }
  /** Reset, but not saved yet; taken back with `onUndo`. */
  | { kind: 'reset'; undoKey: string; over?: string[]; focusId?: string; onUndo?: () => void }
  /** There is nothing above to go back to. */
  | { kind: 'only'; text: string };

const Mark = ({ children }: { children: ReactNode }) => <span className="font-semibold text-accent">{children}</span>;

/** The line's one press. It wraps with the text before it, whose margin is the gap; its own padding is drawn back, so on a new line it starts where words start. */
function LinePress({ onClick, children, ...props }: { onClick: (event: MouseEvent) => void; children: ReactNode; 'aria-label'?: string; 'data-setting-reset'?: string; 'data-model-undo'?: string }) {
  return <Button type="button" variant="quiet" size="small" className="relative z-1 -mx-2 -my-1.5 shrink-0 align-baseline" onClick={onClick} {...props}>{children}</Button>;
}

const LINE = 'text-sm text-muted wrap-anywhere [text-autospace:normal] [text-spacing-trim:trim-start] [word-break:auto-phrase]';

/** The room of one line of an origin, for where none stands yet: half of it above the words and half under them, or all of it (`whole`). */
export const SettingOriginRoom = ({ whole = false }: { whole?: boolean }) =>
  <span aria-hidden className={cn('block text-sm', whole ? 'h-[1.25lh]' : 'h-[0.625lh]')} />;

/**
 * Whose value a setting of a project holds, on a line under the setting's words: the one place and form for every tab.
 * The control beside it shows only the value in effect.
 */
export function SettingOrigin({ id, saved, ...origin }: Origin & {
  id?: string;
  /** For a line that can say too much to hold the room of every wording: what `above` is as saved, or null when the setting is not overridden there. Until a save the line keeps the height of that one, and other words stay on one line, cut short. */
  saved?: string | null;
}) {
  const { t } = useTranslation('panels');
  /** A press goes with its line: made with the keyboard, it hands the focus to the setting's control. */
  const press = (act: () => void) => (event: MouseEvent) => {
    act();
    if (event.detail === 0 && 'focusId' in origin && origin.focusId) document.getElementById(origin.focusId)?.focus();
  };
  const clip = saved !== undefined && (origin.kind !== 'own' || origin.above !== saved);
  const own = (above: string, clip = false) => <span className={cn('me-3', clip && 'min-w-0 truncate')} title={clip ? above : undefined}><span className="me-1"><Mark>{t('settings.origin.own')}</Mark></span> {above}</span>;
  const line = clip ? 'flex min-w-0 items-baseline whitespace-nowrap' : 'block';
  const over = saved ? [saved] : 'over' in origin ? origin.over : undefined;
  const reset = <span><Icon name="undo" className="me-1 inline size-3.5 align-[-0.125em]" />{t('settings.origin.reset')}</span>;
  const held = (children: ReactNode) => over ? <>
    {over.map((above, index) => <HeldWords key={index}>{own(above)}<span className="text-sm font-medium">{reset}</span></HeldWords>)}
    <span className={cn('col-start-1 row-start-1', line)}>{children}</span>
  </> : children;
  return <span id={id} data-setting-origin={origin.kind} className={cn('mt-type-close', LINE, over ? 'grid grid-cols-[minmax(0,1fr)]' : line)}>
    {origin.kind === 'own' && held(<>
      {own(origin.above, clip)}
      {origin.onReset && <LinePress onClick={press(origin.onReset)} data-setting-reset="" aria-label={t('settings.origin.resetNamed', { name: origin.name })}>{reset}</LinePress>}
    </>)}
    {origin.kind === 'inherited' && held(<span className={cn(clip && 'truncate')}>{t('settings.origin.inherited', { project: origin.project })}</span>)}
    {origin.kind === 'reset' && held(<>
      <span className="me-3">{t('settings.origin.willReset')}</span>
      {origin.onUndo && <LinePress onClick={press(origin.onUndo)} data-model-undo={origin.undoKey}>{t('settings.origin.undo')}</LinePress>}
    </>)}
    {origin.kind === 'only' && <Mark>{origin.text}</Mark>}
  </span>;
}
