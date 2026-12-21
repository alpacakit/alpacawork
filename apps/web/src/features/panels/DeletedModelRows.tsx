import { useTranslation } from 'react-i18next';
import type { UseQueryResult } from '@tanstack/react-query';
import { modelRuleId, modelRuleRowSchema, type ModelRuleView, type modelRulesReadResultSchema } from '@alpacawork/contract';
import { Button, HEAD_MARK } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { PendingRegion } from '@/components/ui/loadable';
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
  return <section aria-labelledby={heading} className="grid min-w-0 gap-2 rounded-md border border-line p-3">
    <div className="flex items-center justify-between gap-2">
      <h3 id={heading} className="text-sm font-semibold">{t('models.deleted')}</h3>
      <Button variant="ghost" type="button" size="icon" className={HEAD_MARK} aria-label={t('translation:popup.close')} onClick={close}>
        <Icon name="close" className="size-4" />
      </Button>
    </div>
      {query.isError ? <Message size="line" tone="error" title={t('models.deletedLoadError')}
        action={{ label: t('models.retry'), run: () => query.refetch() }} /> :
        query.isPending ? <PendingRegion pending shape="settingsAi" /> :
        !rows.length ? <Message size="line" tone="empty" title={t('models.noDeleted')} /> :
        <>
          {error && <Message size="line" tone="error" title={t('models.restoreError')} />}
          <ul className="divide-y divide-line">
            {rows.map(row => {
              const { name, parent } = modelRuleRowSchema.parse(row.latest!.content);
              const removedParent = byWork.get(parent);
              const ancestor = removedParent?.latest ?? (parent ? live.get(parent)?.latest : undefined);
              const path = ancestor ? `${modelRuleRowSchema.parse(ancestor.content).name} › ${name}` : name;
              return <li key={modelRuleId(row.key)} className="flex items-center justify-between gap-2 py-1">
                <div className="min-w-0 wrap-anywhere text-sm">
                  <p>{path}</p>
                  <p className="text-xs text-muted">
                    <time dateTime={row.latest!.createdAt}>{date.format(new Date(row.latest!.createdAt))}</time>
                    {removedParent && <span className="block">{t('models.restoreWithParent')}</span>}
                  </p>
                </div>
                <Button variant="ref" type="button" className="min-h-11 min-w-11 shrink-0" disabled={disabled(row)}
                  aria-label={t('models.restoreNamed', { name: path })} onClick={() => void restore(row)}>{t('models.restoreRow')}</Button>
              </li>;
            })}
          </ul>
        </>
      }
  </section>;
}
