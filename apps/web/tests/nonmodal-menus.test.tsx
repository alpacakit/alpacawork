// Transient menus and tips stay non-modal, while scrim-backed surfaces (ModalSheet, Drawer) provide modal assistive
// semantics and focus containment without locking document.body or toggling body.style.pointerEvents.
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import { startI18n } from "@alpacawork/i18n";

let narrow = false;
vi.mock("@/state/view-store", async (actual) => ({ ...await actual<object>(), useNarrow: () => narrow }));

import { QueryClientProvider } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeading, DialogTitle, Drawer, DrawerContent } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Popup } from "@/components/ui/popup";
import { Tip } from "@/components/ui/tip";
import { queryClient } from "@/data/query-client";
import { InlineForm } from "@/features/forms/InlineForm";
import { useCloseOnPressBehind } from "@/features/reader/TaskSheet";

beforeAll(() => startI18n());
afterEach(() => { cleanup(); narrow = false; });

function expectBodyUntouched() {
  expect(document.body.getAttribute("data-scroll-locked")).toBeNull();
  expect(document.body.style.pointerEvents).not.toBe("none");
}

function Harness({ onBehindClick, onRowClick }: { onBehindClick: () => void; onRowClick: () => void }) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <div>
      <button type="button" onClick={onBehindClick}>behind button</button>

      <Popover>
        <PopoverTrigger asChild><button type="button">open popover</button></PopoverTrigger>
        <PopoverContent><button type="button">popover item</button></PopoverContent>
      </Popover>

      <div onClick={onRowClick}>
        <Tip body={<p>tip words</p>} data-tip-box>
          <button type="button" onClick={(event) => event.stopPropagation()}>open tip</button>
        </Tip>
      </div>

      <Tip hover body={<p>hover tip words</p>} data-hover-tip-box>
        <button type="button">hover tip</button>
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
            <Popover>
              <PopoverTrigger asChild><button type="button">open inner popover</button></PopoverTrigger>
              <PopoverContent><button type="button">inner popover item</button></PopoverContent>
            </Popover>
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

test("transient menus stay non-modal, press tips catch outside presses, and scrim surfaces hide background without locking body", async () => {
  narrow = true;
  const onBehindClick = vi.fn();
  const onRowClick = vi.fn();
  const { container } = render(<Harness onBehindClick={onBehindClick} onRowClick={onRowClick} />);
  const behindBtn = screen.getByText("behind button");

  // 1. Popover: non-modal, no scrim, no aria-hidden, closes on Escape.
  const popBtn = screen.getByText("open popover");
  popBtn.focus();
  fireEvent.click(popBtn);
  await screen.findByText("popover item");
  expectBodyUntouched();
  expect(container.getAttribute("aria-hidden")).toBeNull();
  expect(document.querySelector('[data-slot="popover-scrim"]')).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(screen.queryByText("popover item")).toBeNull());

  // 2. Tip opened by press: clicking inside the portaled tip content or on its transparent SurfaceScrim never
  // activates the row or elements behind it, and outside press dismisses through Radix DismissableLayer alone.
  const tipBtn = screen.getByText("open tip");
  tipBtn.focus();
  fireEvent.click(tipBtn);
  const tipWords = await screen.findByText("tip words");
  expectBodyUntouched();
  expect(container.getAttribute("aria-hidden")).toBeNull();
  // Clicking inside the tip content must not bubble across the portal into the clickable row.
  fireEvent.click(tipWords);
  expect(onRowClick).not.toHaveBeenCalled();
  expect(screen.getByText("tip words")).toBeTruthy();
  const tipScrim = document.querySelector<HTMLElement>('[data-slot="popover-scrim"]')!;
  expect(tipScrim).toBeTruthy();
  expect(tipScrim.className).toContain("pointer-events-auto");
  expect(tipScrim.className).not.toContain("overscroll-contain");
  // Wait a tick for Radix DismissableLayer's deferred pointerdown listener registration.
  await new Promise((resolve) => setTimeout(resolve, 0));
  fireEvent.pointerDown(tipScrim, { button: 0 });
  fireEvent.click(tipScrim);
  await waitFor(() => expect(screen.queryByText("tip words")).toBeNull());
  expect(onBehindClick).not.toHaveBeenCalled();
  expect(onRowClick).not.toHaveBeenCalled();

  // 3. Tip opened by hover: stays live with no scrim.
  const hoverBtn = screen.getByText("hover tip");
  fireEvent.pointerEnter(hoverBtn, { pointerType: "mouse" });
  await screen.findByText("hover tip words");
  expectBodyUntouched();
  expect(document.querySelector('[data-slot="popover-scrim"]')).toBeNull();
  fireEvent.pointerLeave(hoverBtn, { pointerType: "mouse" });
  await waitFor(() => expect(screen.queryByText("hover tip words")).toBeNull());

  // 4. Phone Popup (ModalSheet): modal for assistive tech and focus, catches clicks via SurfaceScrim, never locks body.
  const sheetBtn = screen.getByText("open sheet");
  sheetBtn.focus();
  fireEvent.click(sheetBtn);
  const sheetItem = await screen.findByText("sheet item");
  expectBodyUntouched();
  expect(container.getAttribute("aria-hidden")).toBe("true");
  const sheetDialog = document.querySelector<HTMLElement>('[data-slot="sheet"]')!;
  expect(sheetDialog.getAttribute("aria-modal")).toBe("true");
  expect(sheetDialog.contains(document.activeElement)).toBe(true);
  // Focus stays trapped inside the sheet when background receives focus.
  sheetItem.focus();
  behindBtn.focus();
  expect(sheetDialog.contains(document.activeElement)).toBe(true);
  const sheetScrim = document.querySelector<HTMLElement>('[data-slot="sheet-overlay"]')!;
  expect(sheetScrim).toBeTruthy();
  expect(sheetScrim.className).toContain("pointer-events-auto");
  expect(sheetScrim.className).not.toContain("overscroll-contain");
  await new Promise((resolve) => setTimeout(resolve, 0));
  fireEvent.pointerDown(sheetScrim, { button: 0 });
  fireEvent.click(sheetScrim);
  await waitFor(() => expect(screen.queryByText("sheet item")).toBeNull());
  expect(container.getAttribute("aria-hidden")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(sheetBtn));

  // 5. Navigation Drawer: modal for assistive tech and focus, catches clicks via SurfaceScrim, never locks body.
  const drawerBtn = screen.getByText("open drawer");
  drawerBtn.focus();
  fireEvent.click(drawerBtn);
  const drawerItem = await screen.findByText("drawer item");
  expectBodyUntouched();
  expect(container.getAttribute("aria-hidden")).toBe("true");
  const drawerDialog = document.querySelector<HTMLElement>('[data-slot="drawer-content"]')!;
  expect(drawerDialog.getAttribute("aria-modal")).toBe("true");
  // Opening a drawer moves initial focus to its title (no FocusScope event collision with DialogPrimitive.Content).
  expect(document.activeElement).toBe(screen.getByText("Navigation"));
  drawerItem.focus();
  behindBtn.focus();
  expect(drawerDialog.contains(document.activeElement)).toBe(true);
  // Opening a popover from inside the drawer pauses the drawer's FocusScope via Radix's stack (no DOM-order heuristic).
  fireEvent.click(screen.getByText("open inner popover"));
  const innerItem = await screen.findByText("inner popover item");
  innerItem.focus();
  expect(document.activeElement).toBe(innerItem);
  fireEvent.keyDown(innerItem, { key: "Escape" });
  await waitFor(() => expect(screen.queryByText("inner popover item")).toBeNull());
  const drawerScrim = document.querySelector<HTMLElement>('[data-slot="drawer-overlay"]')!;
  expect(drawerScrim).toBeTruthy();
  expect(drawerScrim.className).toContain("pointer-events-auto");
  expect(drawerScrim.className).not.toContain("overscroll-contain");
  await new Promise((resolve) => setTimeout(resolve, 0));
  fireEvent.pointerDown(drawerScrim, { button: 0 });
  fireEvent.click(drawerScrim);
  await waitFor(() => expect(screen.queryByText("drawer item")).toBeNull());
  expect(container.getAttribute("aria-hidden")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(drawerBtn));

  // 6. True Dialog: stays modal and hides the background subtree from assistive tech.
  const dialogBtn = screen.getByText("open dialog");
  dialogBtn.focus();
  fireEvent.click(dialogBtn);
  await screen.findByText("confirm");
  expect(container.getAttribute("aria-hidden")).toBe("true");
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(screen.queryByText("confirm")).toBeNull());
  expect(container.getAttribute("aria-hidden")).toBeNull();
});

function SheetInlineFormHarness({ onCloseTask }: { onCloseTask: () => void }) {
  const [sheetOpen, setSheetOpen] = useState(true);
  const taskFrame = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  useCloseOnPressBehind(true, taskFrame, onCloseTask);
  return (
    <QueryClientProvider client={queryClient}>
      <div data-page>
        <h2>Behind page</h2>
        <div ref={taskFrame}>
          <button ref={anchor} type="button" onClick={() => setSheetOpen(true)}>Change state</button>
          <Popup open={sheetOpen} onOpenChange={setSheetOpen} anchorRef={anchor} label="Change state">
            <InlineForm submitLabel="Send" error={undefined} pending={false} written={() => ""} onSubmit={() => {}} onCancel={() => setSheetOpen(false)}>
              <input aria-label="State title" defaultValue="Done" />
            </InlineForm>
          </Popup>
        </div>
      </div>
    </QueryClientProvider>
  );
}

test("a press inside a framed page closes an open menu, while leaving the window keeps it", async () => {
  render(<><Harness onBehindClick={vi.fn()} onRowClick={vi.fn()} /><iframe title="framed page" /></>);
  fireEvent.click(screen.getByText("open popover"));
  await screen.findByText("popover item");
  fireEvent.blur(window);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.queryByText("popover item")).not.toBeNull();
  screen.getByTitle("framed page").focus();
  fireEvent.blur(window);
  await waitFor(() => expect(screen.queryByText("popover item")).toBeNull());
});

test("pressing the scrim of a sheet containing InlineForm closes only the sheet and keeps the task sheet open", async () => {
  narrow = true;
  const onCloseTask = vi.fn();
  render(<SheetInlineFormHarness onCloseTask={onCloseTask} />);
  await screen.findByLabelText("State title");
  const scrim = document.querySelector<HTMLElement>('[data-slot="sheet-overlay"]')!;
  expect(scrim).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 0));
  fireEvent.pointerDown(scrim, { button: 0 });
  // Clicking the same coordinates hits the still-mounted scrim; if pointerdown dismissed early it would land on Behind page.
  const clickTarget = scrim.isConnected ? scrim : screen.getByText("Behind page");
  fireEvent.pointerUp(clickTarget, { button: 0 });
  fireEvent.click(clickTarget);
  await waitFor(() => expect(screen.queryByLabelText("State title")).toBeNull());
  expect(onCloseTask).not.toHaveBeenCalled();
});

function NestedMenuInSurfaceHarness({ kind }: { kind: "dialog" | "drawer" | "sheet" }) {
  const [open, setOpen] = useState(true);
  const anchor = useRef<HTMLButtonElement>(null);
  const menu = (
    <Popover>
      <PopoverTrigger asChild><button type="button">Add agent</button></PopoverTrigger>
      <PopoverContent><button type="button">Claude Code</button></PopoverContent>
    </Popover>
  );
  if (kind === "dialog") {
    return (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent aria-describedby={undefined}>
          <DialogHeading title="Settings heading" />
          {menu}
        </DialogContent>
      </Dialog>
    );
  }
  if (kind === "drawer") {
    return (
      <Drawer open={open} onOpenChange={setOpen}>
        <DrawerContent>
          <DialogTitle>Settings heading</DialogTitle>
          {menu}
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <>
      <button ref={anchor} type="button">Trigger</button>
      <Popup open={open} onOpenChange={setOpen} anchorRef={anchor} label="Settings heading" heading="Settings heading">
        {menu}
      </Popup>
    </>
  );
}

test.each(["dialog", "sheet"] as const)(
  "a popover opened inside a %s dismisses when another spot inside the same surface is clicked",
  async (kind) => {
    if (kind === "sheet") narrow = true;
    render(<NestedMenuInSurfaceHarness kind={kind} />);
    const heading = await screen.findByText("Settings heading");
    fireEvent.click(screen.getByRole("button", { name: "Add agent" }));
    await screen.findByRole("button", { name: "Claude Code" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    fireEvent.pointerDown(heading, { button: 0 });
    fireEvent.pointerUp(heading, { button: 0 });
    fireEvent.click(heading);

    await waitFor(() => expect(screen.queryByRole("button", { name: "Claude Code" })).toBeNull());
    // The enclosing surface stays open.
    expect(screen.getByText("Settings heading")).toBeTruthy();
  },
);
