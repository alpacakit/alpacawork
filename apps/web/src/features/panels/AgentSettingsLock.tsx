import { useId, type ReactNode } from 'react';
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
export function AgentSettingsLock({ children, explanation }: { children: ReactNode; explanation: string }) {
  return <AgentSettingsExplained explanation={explanation} className="rounded-control bg-line px-2 py-1 text-ink">
    <span aria-hidden="true">🔒 </span>{children}
  </AgentSettingsExplained>;
}
