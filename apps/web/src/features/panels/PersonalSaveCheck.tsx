import { useTranslation } from 'react-i18next';
import { personalSettings } from '@alpacawork/contract';
import { Button } from '@/components/ui/button';
import { usePersonalSettings } from '@/data/personal-settings';
import { intentKey, useWriteIntentStore, writeCheckFailure } from '@/data/write-intent';
import { checkSavedWrite, writeNoticeId } from '@/features/reader/recovery';
import { useToasts } from '@/lib/notify';

/**
 * What a setting's place adds once the notice of its unanswered save has been closed: the same words and the same
 * check. Nothing while that notice stands, so there is one Check at a time.
 */
export function usePersonalSaveCheck(keys: readonly string[]) {
  const { t } = useTranslation('panels');
  const root = usePersonalSettings(state => state.root) ?? '';
  const entries = useWriteIntentStore(state => state.entries);
  const hidden = useToasts(state => state.hidden);
  const checks = keys.flatMap(key => {
    const writeKey = intentKey(root, `personal-setting:${key}`, null);
    const entry = entries[writeKey];
    if (entry?.status !== 'unconfirmed' || !hidden.has(writeNoticeId(entry.operationId))) return [];
    const label = personalSettings.find(item => item.key === key)!.labelKey;
    const failure = writeCheckFailure(root, entry.operationId);
    return [<span key={key} className="flex flex-wrap items-center gap-3">
      <span>
        <span className="block text-balance">{t('forms:writeFailure.checkWhich', { subject: t(label) })}</span>
        <span className="block text-balance">{failure?.displayMessage ?? t('settings.personal.checkHint')}</span>
      </span>
      {!failure && <Button type="button" variant="outline" onClick={() => checkSavedWrite(writeKey)}>
        {t('reader:recovery.check')}</Button>}
    </span>];
  });
  return checks.length ? <>{checks}</> : undefined;
}
