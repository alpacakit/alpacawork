import * as React from 'react';
import { Switch as SwitchPrimitive } from 'radix-ui';
import { cn } from '@/lib/utils';

/**
 * A yes or no that takes effect at once. Off is an outline and a grey knob, on is filled in ink (or working blue when
 * representing a live running state): the two are told apart by shape as well as by where the knob stands, and the
 * outline is seen on a raised surface in either theme. On a phone the area a finger presses reaches past what is drawn,
 * to 44px each way.
 */
export function Switch({ className, tone = 'ink', size = 'md', ...props }: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  tone?: 'ink' | 'working';
  size?: 'md' | 'sm';
}) {
  return <SwitchPrimitive.Root data-slot="switch" className={cn(
    'relative inline-flex shrink-0 cursor-pointer items-center rounded-full border border-control-off bg-transparent transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:cursor-not-allowed disabled:opacity-50 narrow:after:absolute narrow:after:-inset-y-3 narrow:after:content-[\'\']',
    size === 'sm' ? 'h-5 w-8.5 narrow:after:-inset-x-1.5' : 'h-5.5 w-9.5 narrow:after:-inset-x-1',
    tone === 'working' ? 'data-[state=checked]:border-working data-[state=checked]:bg-working' : 'data-[state=checked]:border-ink data-[state=checked]:bg-ink',
    className)} {...props}>
    <SwitchPrimitive.Thumb className={cn(
      'block rounded-full bg-control-off transition-transform data-[state=checked]:bg-bg data-[state=unchecked]:translate-x-0.5',
      size === 'sm' ? 'size-3.5 data-[state=checked]:translate-x-4' : 'size-4 data-[state=checked]:translate-x-4.5',
    )} />
  </SwitchPrimitive.Root>;
}
