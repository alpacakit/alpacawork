import { ApiError } from '@/data/client';
import { postPresence } from '@/data/presence';
import type * as React from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { morningUntil, type PauseChoice } from '@alpacawork/contract';
import type { ProjectedIndexDTO } from '@alpacawork/contract/control';
import { Icon } from '@/components/ui/icon';
import { usePersonalSettings } from '@/data/personal-settings';
import { useFrameSelector } from '@/data/workspace-store';
import { useNow } from '@/state/clock';
import { cn } from '@/lib/utils';
import { notify } from '@/lib/notify';

const UNKNOWN_PRESENCE = { state: 'away' as const, until: null };

type PresenceState = ProjectedIndexDTO['presence']['state'];

// The colour a mark is cut out of: the page, unless the menu (lit) or a button under the pointer says otherwise.
const CUT_RING = 'ring-2 ring-[color:var(--presence-cut,var(--bg))]';
const CUT_FILL = 'bg-[color:var(--presence-cut,var(--bg))]';

/**
 * The state as a chat app shows it: a person with a mark at their foot, the same in the bar and the menu.
 * Present a filled green dot, Away an empty ring, Paused a moon, so each tells by its shape as well as its colour.
 * The mark is cut out of what it sits on, so it stays apart from the person drawn under it.
 */
export function PresenceGlyph({ state, className }: { state: PresenceState; className?: string }) {
  return <span aria-hidden="true" data-presence-glyph={state} className={cn('relative inline-flex size-4 flex-none', className)}>
    <Icon name="human" className="size-full" />
    {state === 'present' && <span className={cn('absolute -right-px -bottom-px size-[7px] rounded-full bg-done', CUT_RING)} />}
    {state === 'away' && <span className={cn('absolute -right-px -bottom-px size-[7px] rounded-full border-[1.5px] border-current', CUT_RING, CUT_FILL)} />}
    {state === 'muted' && <span className={cn('absolute -right-0.5 -bottom-0.5 inline-flex rounded-full p-px', CUT_FILL)}>
      <Icon name="moon" className="size-2 fill-current" strokeWidth={2} /></span>}
  </span>;
}

function formatUntil(until: string | null, zone: string, language: string, now: number) {
  if (!until) return { time: '', tomorrow: false };
  const date = new Date(until);
  const time = new Intl.DateTimeFormat(language, { timeZone: zone, hour: 'numeric', minute: '2-digit', hourCycle: 'h23' }).format(date);
  const day = new Intl.DateTimeFormat(language, { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return { time, tomorrow: day.format(date) !== day.format(now) };
}

/**
 * The person's notification state as the bar and the bar's menu say it: its state, the words that name it in short
 * (Present, Away, or until when it is paused) and in full (the trigger's label).
 */
function usePresenceWords() {
  useNow();
  const now = Date.now();
  const { t, i18n } = useTranslation('chrome');
  const presence = useFrameSelector(data => data?.info.presence ?? UNKNOWN_PRESENCE);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const untilParts = formatUntil(presence.until, zone, i18n.language, now);
  const until = untilParts.tomorrow ? t('presence.mutedUntilTomorrow', { time: untilParts.time })
    : t('presence.mutedUntil', { time: untilParts.time });
  const short = presence.state === 'muted' ? until : t(presence.state === 'present' ? 'presence.present' : 'presence.away');
  const title = presence.state === 'muted' ? t('presence.ariaMuted', { until })
    : t(presence.state === 'present' ? 'presence.ariaPresent' : 'presence.ariaAway');
  return { presence, until, short, title };
}

export function usePresenceControls({ open, anchorRef, present, onClose }: {
  open: boolean; anchorRef: React.RefObject<HTMLElement | null>; present: () => Promise<void>; onClose: () => void;
}) {
  const now = Date.now();
  const { t, i18n } = useTranslation('chrome');
  const { presence, until, short, title } = usePresenceWords();
  const settings = usePersonalSettings();
  const [busy, setBusy] = useState(false);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try { await action(); onClose(); }
    // The menu stays open to try again; what failed is said as the app says any, not in the menu.
    catch (error) { notify.failure(error, { about: 'presence', ...(error instanceof ApiError && error.code === 'restore_changed' ? {} : { text: t('presence.saveFailed') }), from: anchorRef.current }); }
    finally { setBusy(false); }
  };
  const mute = (choice: PauseChoice) => run(() => postPresence('/pause', { duration: choice, timeZone: zone }, true));
  // Only the open menu names the next morning; the trigger's paused-until text uses the saved instant above.
  const morningParts = open && formatUntil(new Date(morningUntil(now, { ...settings.values, 'push.timeZone': zone })).toISOString(),
    zone, i18n.language, now);
  const pauses = !morningParts ? [] as const : [
    { id: 'hour', label: t('presence.pauseHour') },
    { id: 'two-hours', label: t('presence.pauseTwoHours') },
    { id: 'morning', label: morningParts.tomorrow ? t('presence.pauseMorning', { time: morningParts.time })
      : t('presence.pauseMorningToday', { time: morningParts.time }) },
  ] as const;
  return { presence, until, short, title, busy, pauses, mute,
    resume: () => run(() => postPresence('/resume', undefined, true)),
    here: () => run(present), away: () => run(() => postPresence('/away')) };
}
