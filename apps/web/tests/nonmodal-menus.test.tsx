// Menus, popups, tips, phone sheets and navigation drawers stay non-modal so opening them never locks document.body
// or marks sibling subtrees aria-hidden, while true dialogs remain modal.
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import { startI18n } from "@alpacawork/i18n";

let narrow = false;
vi.mock("@/state/view-store", async (actual) => ({ ...await actual<object>(), useNarrow: () => narrow }));

import { Dialog, DialogContent, DialogHeading, DialogTitle, Drawer, DrawerContent } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Popup } from "@/components/ui/popup";
import { Tip } from "@/components/ui/tip";

beforeAll(() => startI18n());
afterEach(() => { cleanup(); narrow = false; });

function expectPageUnmodified(container: HTMLElement) {
  expect(container.getAttribute("aria-hidden")).toBeNull();
  expect(document.body.getAttribute("data-scroll-locked")).toBeNull();
  expect(document.body.style.pointerEvents).not.toBe("none");
}

function Harness() {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <div>
      <Popover>
        <PopoverTrigger asChild><button type="button">open popover</button></PopoverTrigger>
        <PopoverContent><button type="button">popover item</button></PopoverContent>
      </Popover>

      <Tip body={<p>tip words</p>} data-tip-box>
        <button type="button">open tip</button>
      </Tip>

      <button ref={anchor} type="button" onClick={() => setSheetOpen(true)}>open sheet</button>
      <Popup open={sheetOpen} onOpenChange={setSheetOpen} anchorRef={anchor} label="State menu">
        <button type="button">sheet item</button>
      </Popup>

      <button type="button" onClick={() => setDrawerOpen(true)}>open drawer</button>
      {drawerOpen && (
        <Drawer open onOpenChange={setDrawerOpen}>
          <DrawerContent>
            <DialogTitle>Navigation</DialogTitle>
            <button type="button">drawer item</button>
          </DrawerContent>
        </Drawer>
      )}

      <button type="button" onClick={() => setDialogOpen(true)}>open dialog</button>
      {dialogOpen && (
        <Dialog open onOpenChange={setDialogOpen}>
          <DialogContent aria-describedby={undefined}>
            <DialogHeading title="Confirm action" />
            <button type="button">confirm</button>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

test("transient menus, tips, phone sheets and drawers stay non-modal while dialogs stay modal", async () => {
  narrow = true;
  const { container } = render(<Harness />);

  // 1. Popover: non-modal, closes on Escape.
  const popBtn = screen.getByText("open popover");
  popBtn.focus();
  fireEvent.click(popBtn);
  await screen.findByText("popover item");
  expectPageUnmodified(container);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(screen.queryByText("popover item")).toBeNull());

  // 2. Tip opened by press: non-modal, closes on Escape.
  const tipBtn = screen.getByText("open tip");
  tipBtn.focus();
  fireEvent.click(tipBtn);
  await screen.findByText("tip words");
  expectPageUnmodified(container);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(screen.queryByText("tip words")).toBeNull());

  // 3. Phone Popup (ModalSheet): non-modal with scrim, closes on scrim click and returns focus.
  const sheetBtn = screen.getByText("open sheet");
  sheetBtn.focus();
  fireEvent.click(sheetBtn);
  await screen.findByText("sheet item");
  expectPageUnmodified(container);
  const sheetScrim = document.querySelector<HTMLElement>('[data-slot="sheet-overlay"]')!;
  expect(sheetScrim).toBeTruthy();
  fireEvent.pointerDown(sheetScrim, { button: 0 });
  fireEvent.click(sheetScrim);
  await waitFor(() => expect(screen.queryByText("sheet item")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(sheetBtn));

  // 4. Navigation Drawer: non-modal with scrim, closes on scrim click and returns focus.
  const drawerBtn = screen.getByText("open drawer");
  drawerBtn.focus();
  fireEvent.click(drawerBtn);
  await screen.findByText("drawer item");
  expectPageUnmodified(container);
  const drawerScrim = document.querySelector<HTMLElement>('[data-slot="drawer-overlay"]')!;
  expect(drawerScrim).toBeTruthy();
  fireEvent.pointerDown(drawerScrim, { button: 0 });
  fireEvent.click(drawerScrim);
  await waitFor(() => expect(screen.queryByText("drawer item")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(drawerBtn));

  // 5. True Dialog: stays modal and hides the background subtree from assistive tech.
  const dialogBtn = screen.getByText("open dialog");
  dialogBtn.focus();
  fireEvent.click(dialogBtn);
  await screen.findByText("confirm");
  expect(container.getAttribute("aria-hidden")).toBe("true");
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(screen.queryByText("confirm")).toBeNull());
  expect(container.getAttribute("aria-hidden")).toBeNull();
});
