import { useTranslation } from 'react-i18next';
import type { UseQueryResult } from '@tanstack/react-query';
import { modelRuleId, modelRuleRowSchema, type ModelRuleView, type modelRulesReadResultSchema } from '@alpacawork/contract';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { RegionSkeleton } from '@/components/ui/skeleton';
import { SettingPlaceholder } from '@/components/settings/SettingPlaceholder';
import { SettingList } from '@/components/settings/SettingList';
import { Message } from '@/components/ui/message';
import type { Scope } from './model-draft';

export function DeletedModelRows({ heading, scope, query, live, close, restore, error, disabled }: {
  heading: string;
  scope: Scope;
  query: UseQueryResult<ReturnType<typeof modelRulesReadResultSchema.parse>>;
  live: ReadonlyMap<string, ModelRuleView>;
  close: () => void;
  restore: (row: ModelRuleView) => Promise<void>;
  error: boolean;
  disabled: (row: ModelRuleView) => boolean;
}) {
  const { t, i18n } = useTranslation(['panels', 'translation']);
  const deleted = query.data?.rows ?? [];
  const byWork = new Map(deleted.map(row => [row.key.work, row]));
  const rows = deleted.filter(row => row.key.kind === 'row' && row.key.project === scope && row.latest);
  const date = new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: 'medium', timeStyle: 'short' });
  // A list of its own above the rows: its heading line, then what is deleted.
  return <section aria-labelledby={heading} className="mt-2">
    <SettingList>
      <div className="row-inset flex min-h-11 items-center justify-between gap-2">
        <h3 id={heading} className="text-base font-semibold">{t('models.deleted')}</h3>
        <Button variant="quiet" type="button" size="icon" className="press-end" aria-label={t('translation:popup.close')} onClick={close}>
          <Icon name="close" className="size-4" />
        </Button>
      </div>
      {query.isError ? <div className="row-inset py-3"><Message size="line" tone="error" title={t('models.deletedLoadError')}
        action={{ label: t('models.retry'), run: () => query.refetch() }} /></div> :
        query.isPending ? <SettingPlaceholder><RegionSkeleton shape="settingRows" rows={1} /></SettingPlaceholder> :
        !rows.length ? <div className="row-inset py-3"><Message size="line" tone="empty" title={t('models.noDeleted')} /></div> :
        <>
          {error && <div className="row-inset py-3"><Message size="line" tone="error" title={t('models.restoreError')} /></div>}
          <ul className="row-lines list-none p-0">
            {rows.map(row => {
              const { name, parent } = modelRuleRowSchema.parse(row.latest!.content);
              const removedParent = byWork.get(parent);
              const ancestor = removedParent?.latest ?? (parent ? live.get(parent)?.latest : undefined);
              const path = ancestor ? `${modelRuleRowSchema.parse(ancestor.content).name} › ${name}` : name;
              return <li key={modelRuleId(row.key)} className="row-inset flex min-h-13 items-center justify-between gap-2 py-2 narrow:min-h-14">
                <div className="min-w-0 wrap-anywhere text-base">
                  <p>{path}</p>
                  <p className="text-sm text-muted">
                    <time dateTime={row.latest!.createdAt}>{date.format(new Date(row.latest!.createdAt))}</time>
                    {removedParent && <span className="block">{t('models.restoreWithParent')}</span>}
                  </p>
                </div>
                <Button variant="quiet" size="small" type="button" className="touch-target -me-2 shrink-0 [--touch-room-x:--spacing(2)] [--touch-room-y:--spacing(4)]" disabled={disabled(row)}
                  aria-label={t('models.restoreNamed', { name: path })} onClick={() => void restore(row)}>{t('models.restoreRow')}</Button>
              </li>;
            })}
          </ul>
        </>
      }
    </SettingList>
  </section>;
}
