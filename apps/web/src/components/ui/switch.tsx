import * as React from 'react';
import { Switch as SwitchPrimitive } from 'radix-ui';
import { cn } from '@/lib/utils';

/**
 * A yes or no that takes effect at once. Off is an outline and a grey knob; on is filled in ink, as a checked box or
 * radio is, on every screen. The two are told apart by shape as well as by where the knob stands, and the outline is
 * seen on a raised surface in either theme. For a finger the press reaches past what is drawn, to 44px each way
 * (`touch-target`).
 */
export function Switch({ className, size = 'md', ...props }: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  size?: 'md' | 'sm';
}) {
  return <SwitchPrimitive.Root data-slot="switch" className={cn(
    'touch-target frame-lined inline-flex shrink-0 cursor-pointer items-center rounded-full border-control-off bg-transparent transition-colors [--touch-room-y:--spacing(3)] data-[state=checked]:border-ink data-[state=checked]:bg-ink disabled:cursor-not-allowed disabled:opacity-50',
    size === 'sm' ? 'h-5 w-8.5' : 'h-5.5 w-9.5',
    className)} {...props}>
    <SwitchPrimitive.Thumb className={cn(
      'block rounded-full bg-control-off transition-transform data-[state=checked]:bg-surface data-[state=unchecked]:translate-x-0.5',
      size === 'sm' ? 'size-3.5 data-[state=checked]:translate-x-4' : 'size-4 data-[state=checked]:translate-x-4.5',
    )} />
  </SwitchPrimitive.Root>;
}
