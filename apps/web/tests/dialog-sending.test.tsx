// What was confirmed in a dialog or a drawer is being sent: closing it would look like taking that back, so it stays.
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { startI18n } from '@alpacawork/i18n';
import { Dialog, DialogClose, DialogContent, DialogTitle, Drawer, DrawerContent } from '@/components/ui/dialog';
beforeAll(() => startI18n());
afterEach(cleanup);

it.each([[Dialog, DialogContent], [Drawer, DrawerContent]] as const)('closes only while nothing confirmed in it is being sent', (Surface, Content) => {
  const change = vi.fn();
  const shown = (sending: boolean) => <Surface open sending={sending} onOpenChange={change}><Content aria-describedby={undefined}>
    <DialogTitle>Delete it</DialogTitle><DialogClose>Close</DialogClose></Content></Surface>;
  const { rerender } = render(shown(true));
  fireEvent.click(screen.getByText('Close'));
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  expect(change).not.toHaveBeenCalled();
  rerender(shown(false));
  fireEvent.click(screen.getByText('Close'));
  expect(change).toHaveBeenLastCalledWith(false);
});
