import type { MouseEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';

/** What the scope above holds, as the line under an overridden setting says it. `source`: whose it is, null for the global settings. */
export function useAboveWords() {
  const { t } = useTranslation('panels');
  return (source: string | null, value: string, same: boolean) => source === null
    ? t(same ? 'settings.origin.globalSame' : 'settings.origin.global', { value })
    : t(same ? 'settings.origin.sourceSame' : 'settings.origin.source', { source, value });
}

type Origin =
  /**
   * The project's own value stands over the one above. `above` says that one; `name` and `source` name what Reset does.
   * Reset goes with the line: pressed with the keyboard, it hands the focus to `focusId`.
   */
  | { kind: 'own'; above: string; name: string; source: string | null; focusId?: string; onReset?: () => void }
  /** The value of a project above. One of the global settings needs no line: that is where a setting starts. */
  | { kind: 'inherited'; project: string }
  /** Reset, but not saved yet; taken back with `onUndo`. */
  | { kind: 'reset'; undoKey: string; onUndo?: () => void }
  /** There is nothing above to go back to. */
  | { kind: 'only'; text: string };

const Mark = ({ children }: { children: ReactNode }) => <span className="font-semibold text-accent">{children}</span>;

/** The line's one press. It wraps with the text before it, whose margin is the gap; its own padding is drawn back, so on a new line it starts where words start. */
function LinePress({ onClick, children, ...props }: { onClick: (event: MouseEvent) => void; children: ReactNode; 'aria-label'?: string; 'data-setting-reset'?: string; 'data-model-undo'?: string }) {
  return <Button type="button" variant="quiet" size="small" className="relative z-1 -mx-2 -my-1.5 align-baseline" onClick={onClick} {...props}>{children}</Button>;
}

/**
 * Whose value a setting of a project holds, on a line under the setting's words: the one place and form for every tab.
 * The control beside it shows only the value in effect.
 */
export function SettingOrigin({ id, ...origin }: Origin & { id?: string }) {
  const { t } = useTranslation('panels');
  return <span id={id} data-setting-origin={origin.kind}
    className="mt-type-close block text-sm text-muted wrap-anywhere [text-autospace:normal] [text-spacing-trim:trim-start] [word-break:auto-phrase]">
    {origin.kind === 'own' && <>
      <span className="me-3"><span className="me-1"><Mark>{t('settings.origin.own')}</Mark></span> {origin.above}</span>
      {origin.onReset && <LinePress onClick={(event) => {
        origin.onReset!();
        if (event.detail === 0 && origin.focusId) document.getElementById(origin.focusId)?.focus();
      }} data-setting-reset="" aria-label={origin.source === null
        ? t('settings.origin.resetGlobal', { name: origin.name }) : t('settings.origin.resetSource', { name: origin.name, source: origin.source })}>
        <span><Icon name="undo" className="me-1 inline size-3.5 align-[-0.125em]" />{t('settings.origin.reset')}</span></LinePress>}
    </>}
    {origin.kind === 'inherited' && t('settings.origin.inherited', { project: origin.project })}
    {origin.kind === 'reset' && <>
      <span className="me-3">{t('settings.origin.willReset')}</span>
      {origin.onUndo && <LinePress onClick={origin.onUndo} data-model-undo={origin.undoKey}>{t('settings.origin.undo')}</LinePress>}
    </>}
    {origin.kind === 'only' && <Mark>{origin.text}</Mark>}
  </span>;
}
