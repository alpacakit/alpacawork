import type { MouseEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { cn } from '@/lib/utils';

/** What the scope above holds, as the line under an overridden setting says it. `source`: whose it is, null for the global settings. */
export function useAboveWords() {
  const { t } = useTranslation('panels');
  return (source: string | null, value: string, same: boolean) => source === null
    ? t(same ? 'settings.origin.globalSame' : 'settings.origin.global', { value })
    : t(same ? 'settings.origin.sourceSame' : 'settings.origin.source', { source, value });
}

type Origin =
  /**
   * The project's own value stands over the one above. `above` says that one; `name` is the setting's, for Reset to be told apart.
   */
  | { kind: 'own'; above: string; name: string; focusId?: string; onReset?: () => void }
  /** The value of a project above. One of the global settings needs no line: that is where a setting starts. */
  | { kind: 'inherited'; project: string }
  /** Reset, but not saved yet; taken back with `onUndo`. The line keeps the room of `over`, the words it had before, so nothing under it moves. */
  | { kind: 'reset'; undoKey: string; over?: string; focusId?: string; onUndo?: () => void }
  /** There is nothing above to go back to. */
  | { kind: 'only'; text: string };

const Mark = ({ children }: { children: ReactNode }) => <span className="font-semibold text-accent">{children}</span>;

/** The line's one press. It wraps with the text before it, whose margin is the gap; its own padding is drawn back, so on a new line it starts where words start. */
function LinePress({ onClick, children, ...props }: { onClick: (event: MouseEvent) => void; children: ReactNode; 'aria-label'?: string; 'data-setting-reset'?: string; 'data-model-undo'?: string }) {
  return <Button type="button" variant="quiet" size="small" className="relative z-1 -mx-2 -my-1.5 align-baseline" onClick={onClick} {...props}>{children}</Button>;
}

const LINE = 'text-sm text-muted wrap-anywhere [text-autospace:normal] [text-spacing-trim:trim-start] [word-break:auto-phrase]';

/** The room of one line of an origin, for where none stands yet: half of it above the words and half under them, or all of it (`whole`). */
export const SettingOriginRoom = ({ whole = false }: { whole?: boolean }) =>
  <span aria-hidden className={cn('block text-sm', whole ? 'h-[1.25lh]' : 'h-[0.625lh]')} />;

/**
 * Whose value a setting of a project holds, on a line under the setting's words: the one place and form for every tab.
 * The control beside it shows only the value in effect.
 */
export function SettingOrigin({ id, ...origin }: Origin & { id?: string }) {
  const { t } = useTranslation('panels');
  /** A press goes with its line: made with the keyboard, it hands the focus to the setting's control. */
  const press = (act: () => void) => (event: MouseEvent) => {
    act();
    if (event.detail === 0 && 'focusId' in origin && origin.focusId) document.getElementById(origin.focusId)?.focus();
  };
  const own = (above: string) => <span className="me-3"><span className="me-1"><Mark>{t('settings.origin.own')}</Mark></span> {above}</span>;
  const reset = <span><Icon name="undo" className="me-1 inline size-3.5 align-[-0.125em]" />{t('settings.origin.reset')}</span>;
  return <span id={id} data-setting-origin={origin.kind} className={cn('mt-type-close', LINE, origin.kind === 'reset' ? 'grid' : 'block')}>
    {origin.kind === 'own' && <>
      {own(origin.above)}
      {origin.onReset && <LinePress onClick={press(origin.onReset)} data-setting-reset="" aria-label={t('settings.origin.resetNamed', { name: origin.name })}>{reset}</LinePress>}
    </>}
    {origin.kind === 'inherited' && t('settings.origin.inherited', { project: origin.project })}
    {origin.kind === 'reset' && <>
      {origin.over && <span aria-hidden className="invisible col-start-1 row-start-1">{own(origin.over)}<span className="text-sm font-medium">{reset}</span></span>}
      <span className="col-start-1 row-start-1">
        <span className="me-3">{t('settings.origin.willReset')}</span>
        {origin.onUndo && <LinePress onClick={press(origin.onUndo)} data-model-undo={origin.undoKey}>{t('settings.origin.undo')}</LinePress>}
      </span>
    </>}
    {origin.kind === 'only' && <Mark>{origin.text}</Mark>}
  </span>;
}
