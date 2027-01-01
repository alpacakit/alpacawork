import { useId, type ReactNode } from 'react';
import { Icon } from '@/components/ui/icon';
import { Tip } from '@/components/ui/tip';
import { cn } from '@/lib/utils';

/** A hover/tap explanation for a fact the form shows (a fixed part, or the default agent). */
export function AgentSettingsExplained({ children, explanation, className }: { children: ReactNode; explanation: string; className?: string }) {
  const id = useId();
  return <Tip hover body={explanation} id={id} role="tooltip" style={{ animation: 'none' }} align="start" className="w-60 p-3 font-sans"
    onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}>
    <button type="button" aria-describedby={id} className={cn('touch-target-y cursor-pointer text-left', className)}>{children}</button>
  </Tip>;
}
/** Fixed adapter prefixes and fixed environment names. */
export function AgentSettingsLock({ children, explanation, className }: { children: ReactNode; explanation: string; className?: string }) {
  return <AgentSettingsExplained explanation={explanation} className={cn('rounded-control bg-well px-2 py-1 text-ink', className)}>
    <Icon name="lock" aria-hidden="true" className="me-1 inline size-3.5 align-[-0.15em] text-muted" />{children}
  </AgentSettingsExplained>;
}
