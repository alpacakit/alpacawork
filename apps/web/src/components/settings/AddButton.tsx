import type { ComponentProps } from 'react';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { cn } from '@/lib/utils';

/** The press that adds to a group (an agent, a field, a snippet): the same face wherever it stands. */
export function AddButton({ className, children, ...props }: Omit<ComponentProps<typeof Button>, 'variant' | 'type'>) {
  return <Button type="button" variant="outline" className={cn('flex-none gap-1.5', className)} {...props}>
    <Icon name="plus" aria-hidden="true" className="size-3.5 flex-none" />{children}
  </Button>;
}
