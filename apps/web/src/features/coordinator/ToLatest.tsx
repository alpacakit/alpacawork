import { useEffect, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { Icon } from '@/components/ui/icon';
import { useReplyNavigation } from './reply-navigation';
import { conversationTool, markTool } from './task-action-slot';
import { scrollThreadToEnd } from './thread-position';

/**
 * Reserves a place in the conversation's footer while the thread is open. The control is available only when
 * the scroll position is short of the end and there is no reply return taking its place.
 */
export function ToLatest({ area }: { area: RefObject<HTMLDivElement | null> }) {
  const { t } = useTranslation('ui');
  const returning = useReplyNavigation(state => !!state.back);
  const holder = area.current;
  const [away, setAway] = useState(false);
  useEffect(() => {
    const scroller = holder?.querySelector<HTMLElement>(':scope > [data-card-scroll]');
    if (!scroller) return;
    const read = () => setAway(scroller.hasAttribute('data-thread-away'));
    const marks = new (scroller.ownerDocument.defaultView ?? window).MutationObserver(read);
    marks.observe(scroller, { attributes: true, attributeFilter: ['data-thread-away'] });
    read();
    return () => marks.disconnect();
  }, [holder]);
  const down = () => {
    const scroller = holder?.querySelector<HTMLElement>(':scope > [data-card-scroll]');
    if (scroller) scrollThreadToEnd(scroller, true);
  };
  const visible = !!holder && away && !returning;
  return <button type="button" data-coordinator-to-latest aria-hidden={!visible || undefined} tabIndex={visible ? undefined : -1} aria-label={t('coordinatorCard.toLatest')} title={t('coordinatorCard.toLatest')}
    onPointerDown={event => event.preventDefault()} onClick={down}
    className={cn(conversationTool, markTool,
      !visible && "invisible")}>
    <Icon name="arrowDown" className="size-4" />
  </button>;
}
