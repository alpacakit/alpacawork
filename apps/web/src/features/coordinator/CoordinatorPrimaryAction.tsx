import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { cn } from '@/lib/utils';
import { CoordinatorSetup } from './CoordinatorStatus';
import type { CoordinatorAction } from './coordinator-launch';

/** Nothing to send yet: no fill, so the filled button means “this will be sent”. */
const NOTHING_TO_SEND = 'disabled:border-transparent disabled:bg-transparent disabled:text-soft disabled:opacity-100 disabled:hover:border-transparent disabled:hover:bg-transparent';

export function CoordinatorPrimaryAction({ action, className, disabled, ...button }: ComponentProps<typeof Button> & { action: CoordinatorAction }) {
  const { t } = useTranslation('ui');
  // Sending looks the same whatever is sent; only what stands before it is in words.
  const labeled = action === 'checking' || action === 'setup';
  const face = cn(className, labeled && 'w-auto px-3 narrow:w-auto pointer-coarse:w-auto');
  if (action === 'setup') return <CoordinatorSetup className={face} />;

  const label = t(action === 'checking' ? 'coordinatorCard.checkingSetup'
    : action === 'sendAnswer' ? 'coordinatorCard.sendAnswer' : 'coordinatorCard.send');
  return <Button {...button} data-ask-send className={cn(face, NOTHING_TO_SEND)} aria-label={label} disabled={disabled || action === 'checking'}>
    {labeled ? <span className="cap-box">{label}</span> : <Icon name="plane" className="size-4 flex-none" />}
  </Button>;
}
