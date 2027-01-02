import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { uiLocaleOrDefault } from '@alpacawork/core/ui-language';
import { desktopRemovedSchema, uninstallGuideUrl, type DesktopRemovedAnswer } from '@alpacawork/contract';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeading } from '@/components/ui/dialog';
import { api, useWorkspaceInfo } from '@/data/queries';
import { workspaceWriteBasis } from '@/data/connection';
import { queryClient } from '@/data/query-client';
import { describeProblem } from '@/features/forms/problem-text';
import { isAgentView } from '@/lib/agent-view';
import { notify, recordFailure } from '@/lib/notify';
import { desktopRemovedKey } from './desktop-removed-state';

/**
 * Asked on this PC once the desktop app that installed the server is gone: the server opens this page for it. Closing it
 * answers nothing; it asks again on the next page load. The server goes away with the removal it starts: once the page
 * can't reach it, the removal is past what can be in the way.
 */
export function DesktopRemovedDialog() {
  const { t, i18n } = useTranslation('panels');
  const root = useWorkspaceInfo(info => info.root), key = desktopRemovedKey(root);
  const status = useQuery({ queryKey: key, queryFn: ({ signal }) => api.request('desktop-removed', desktopRemovedSchema, signal),
    enabled: !!root && !isAgentView(), refetchOnWindowFocus: true, refetchInterval: query => query.state.data?.state === 'removing' ? 1000 : false });
  const [deleteData, setDeleteData] = useState(false);
  const [closed, setClosed] = useState(false);
  const [sending, setSending] = useState(false);
  /** This page started the removal, so it knows what becomes of the data. */
  const [started, setStarted] = useState(false);
  const [back, setBack] = useState(false);
  const current = status.data;
  if (closed || !current || current.state === 'none') return null;
  const answer = async (choice: DesktopRemovedAnswer) => {
    setSending(true);
    try {
      queryClient.setQueryData(key, await api.request('desktop-removed', desktopRemovedSchema, undefined, choice, undefined, workspaceWriteBasis()));
      setBack(false);
      setStarted(choice.answer === 'remove');
    } catch (error) {
      recordFailure(error, 'answer about the removed desktop app');
      notify.error(t('desktopRemoved.answerFailed'), { detail: describeProblem(error).detail });
    } finally { setSending(false); }
  };
  const close = () => setClosed(true);
  const dataPlan = (chosen: 'dataGoes' | 'dataPending') => <p className="text-sm text-muted [word-break:auto-phrase]">
    {t(`desktopRemoved.${deleteData ? chosen : 'dataKept'}`)}
    <code className="block [overflow-wrap:anywhere]">{root}</code>
  </p>;
  const guide = <a className="inline-link mt-3 inline-block text-sm" href={uninstallGuideUrl(uiLocaleOrDefault(i18n.language))} target="_blank" rel="noreferrer">
    {t('desktopRemoved.guide')}</a>;
  if (current.state === 'removing') {
    const step = status.isError ? 'stopped' : 'removing';
    return <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent data-desktop-removed={step}>
        <DialogHeading title={t(`desktopRemoved.${step}Title`)} description={t(`desktopRemoved.${step}Body`)} />
        {(started || step === 'stopped') && <DialogBody>
          {started && dataPlan('dataGoes')}
          {step === 'stopped' && guide}
        </DialogBody>}
      </DialogContent>
    </Dialog>;
  }
  const blocked = back ? null : current.blocked;
  const keep = <Button variant="outline" disabled={sending} onClick={() => void answer({ answer: 'keep' })}>{t('desktopRemoved.keep')}</Button>;
  const goBack = <Button variant="outline" disabled={sending} onClick={() => setBack(true)}>{t('desktopRemoved.back')}</Button>;
  const remove = (label: string, stopAgents = false) => <Button disabled={sending}
    onClick={() => void answer({ answer: 'remove', deleteData, stopAgents })}>{label}</Button>;
  return <Dialog open sending={sending} onOpenChange={open => { if (!open) close(); }}>
    <DialogContent data-desktop-removed={blocked ?? 'asking'}>
      <DialogHeading title={t(blocked ? `desktopRemoved.${blocked}Title` : 'desktopRemoved.title')}
        description={t(blocked ? `desktopRemoved.${blocked}Body` : 'desktopRemoved.body')} />
      <DialogBody>
        {blocked === null && <label className="flex cursor-pointer items-start gap-3">
          <input type="checkbox" name="delete-data" className="mt-1 size-4 flex-none accent-ink" checked={deleteData} disabled={sending}
            aria-describedby="desktop-removed-data" onChange={event => setDeleteData(event.target.checked)} />
          <span className="min-w-0">
            <span className="block text-base [word-break:auto-phrase]">{t('desktopRemoved.deleteData')}</span>
            <span id="desktop-removed-data" className="block text-sm text-muted [word-break:auto-phrase]">
              <code className="block [overflow-wrap:anywhere]">{root}</code>
              <span className={deleteData ? 'text-error' : undefined}>{t(deleteData ? 'desktopRemoved.dataLost' : 'desktopRemoved.dataStays')}</span>
            </span>
          </span>
        </label>}
        {blocked && dataPlan('dataPending')}
        {(!blocked || blocked === 'failed') && guide}
        <DialogFooter className="flex-wrap">
          {blocked ? goBack : keep}
          {blocked === null ? remove(t('desktopRemoved.remove'))
            : blocked === 'agents' ? remove(t('desktopRemoved.stopAndRemove'), true) : remove(t('desktopRemoved.retry'))}
        </DialogFooter>
      </DialogBody>
    </DialogContent>
  </Dialog>;
}
