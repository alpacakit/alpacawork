import { compositionClock, timeoutClock } from "./timing";
import { test, expect, vi } from "vitest";
import { useRef, useState } from "react";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { Dialog, DialogContent, DialogHeading } from "../src/components/ui/dialog";
import { Popup } from "../src/components/ui/popup";
import { StateControl } from "../src/features/forms/ReportInputs";
import { useDialogStore } from "../src/state/dialog-store";
import { TestWorkspace, narrowScreen, screenData, tree, dto } from "./fixtures";
import { setupForms, refusal, submit, reportData, reportPopup, reportMemoField } from "./forms-fixture";

setupForms();

test("Enter and Esc during IME composition are left to the IME: no save, no close", async () => {
  const elapse = compositionClock();
  // The state form writes directly, independent of the conversation input.
  const post = vi.spyOn(globalThis, "fetch").mockResolvedValue(refusal(409));
  const data = screenData(tree({ tasks: [dto({ hash: "a".repeat(64) })] }));
  render(<TestWorkspace data={data}>{reportPopup(data.tasks[0]!)}</TestWorkspace>);
  fireEvent.change(reportMemoField(), { target: { value: "報告" } });
  fireEvent.keyDown(reportMemoField(), { key: "Enter", metaKey: true, isComposing: true });
  // A send would follow the form's check of its values: let that run before saying none went.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(post).not.toHaveBeenCalled();
  expect(useDialogStore.getState().dialog).toMatchObject({ form: "report" });
  elapse(50);
  fireEvent.keyDown(reportMemoField(), { key: "Enter", metaKey: true });
  await waitFor(() => expect(post).toHaveBeenCalledOnce());
});

test("a closed dialog gives the focus back only if nothing took it since: a menu opened meanwhile stays open", async () => {
  function Screen() {
    const [dialog, setDialog] = useState(false);
    const [menu, setMenu] = useState(false);
    const menuAt = useRef<HTMLButtonElement>(null);
    return <>
      <button onClick={() => setDialog(true)}>Settings</button>
      {/* Mounted while open, as the dialog host does, so it remembers the button that opened it. */}
      {dialog && <Dialog open onOpenChange={setDialog}><DialogContent><DialogHeading title="Settings dialog" /></DialogContent></Dialog>}
      <Popup open={menu} onOpenChange={setMenu} label="Menu" anchorRef={menuAt} anchor={<button ref={menuAt} onClick={() => setMenu(true)}>Menu</button>}>
        <button>Item</button>
      </Popup>
    </>;
  }
  render(<Screen />);
  const opener = screen.getByRole("button", { name: "Settings" });
  opener.focus();
  fireEvent.click(opener);
  await screen.findByRole("dialog", { name: "Settings dialog" });
  const elapse = timeoutClock();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  // The menu is opened before the closed dialog's focus return runs (a click is handled ahead of a timer under load).
  fireEvent.click(screen.getByRole("button", { name: "Menu" }));
  const item = screen.getByRole("button", { name: "Item" });
  await elapse(50);
  vi.useRealTimers();
  expect(screen.queryByRole("button", { name: "Item" })).toBe(item);
  expect(document.activeElement).toBe(item);
});

test("a sheet (the narrow width's popup) closed with Esc gives the focus back to the button that opened it", async () => {
  const narrow = narrowScreen(true);
  try {
    const data = reportData();
    render(<TestWorkspace data={data}><StateControl task={data.tasks[0]!} /></TestWorkspace>);
    const opener = screen.getByRole("button", { name: "Change state" });
    opener.focus();
    fireEvent.click(opener);
    const sheet = await screen.findByRole("dialog", { name: `Change the state of ${data.tasks[0]!.id}` });
    expect(sheet.getAttribute("data-slot")).toBe("sheet");
    // The popover's width is the popover's: the sheet spans the screen.
    expect(sheet.className).toContain("inset-x-0");
    expect(sheet.className).not.toMatch(/(^|\s)w-\d/);
    fireEvent.keyDown(sheet, { key: "Escape" });
    await waitFor(() => expect(useDialogStore.getState().dialog).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  } finally { narrow.restore(); }
});

test("the state popup ignores Esc during IME composition and closes on a plain Esc; the sheet does the same", async () => {
  vi.spyOn(globalThis, "fetch");
  const data = reportData();
  const check = async () => {
    const elapse = compositionClock();
    const field = reportMemoField();
    fireEvent.change(field, { target: { value: "Draft" } });
    fireEvent.keyDown(field, { key: "Escape", isComposing: true });
    expect(useDialogStore.getState().dialog).toMatchObject({ form: "report" });
    expect((reportMemoField()).value).toBe("Draft");
    elapse(50);
    fireEvent.keyDown(field, { key: "Escape" });
    await waitFor(() => expect(useDialogStore.getState().dialog).toBeNull());
    expect(screen.queryByRole("textbox")).toBeNull();
  };
  const view = render(<TestWorkspace data={data}>{reportPopup(data.tasks[0]!)}</TestWorkspace>);
  await check();
  view.unmount();
  const narrow = narrowScreen(true);
  try {
    render(<TestWorkspace data={data}>{reportPopup(data.tasks[0]!)}</TestWorkspace>);
    await screen.findByRole("dialog", { name: `Change the state of ${data.tasks[0]!.id}` });
    await check();
  } finally { narrow.restore(); }
});

test("the state popup keeps what is typed when the width crosses the narrow line; it can send without the coordinator input", async () => {
  const narrow = narrowScreen(false);
  try {
    const data = reportData();
    render(<TestWorkspace data={data}>{reportPopup(data.tasks[0]!)}</TestWorkspace>);
    fireEvent.change(reportMemoField(), { target: { value: "Work continues." } });
    expect(submit("Update").disabled).toBe(false);
    narrow.set(true);
    expect(await screen.findByRole("dialog", { name: `Change the state of ${data.tasks[0]!.id}` })).toBeTruthy();
    expect((reportMemoField()).value).toBe("Work continues.");
    narrow.set(false);
    expect(reportMemoField().value).toBe("Work continues.");
    expect(submit("Update").disabled).toBe(false);
  } finally { narrow.restore(); }
});

