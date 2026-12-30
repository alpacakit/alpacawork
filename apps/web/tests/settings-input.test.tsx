import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { SettingsDialog as SettingsBody } from "./settings-fixture";
import { useDialogStore } from "../src/state/dialog-store";
import { queryClient } from "../src/data/query-client";
import { screenData, TestWorkspace } from "./fixtures";

vi.mock("../src/data/mobile-access", () => ({ useMobileAccess: () => ({
  data: { status: "serving", publicUrl: null }, isPending: false, isError: false,
}) }));
beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => { cleanup(); useDialogStore.getState().close(); queryClient.clear(); });

let coarse = false;
let listeners: Set<() => void>;
beforeEach(() => {
  coarse = false;
  listeners = new Set();
  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => query === "(pointer: coarse)" ? {
    ...original(query), get matches() { return coarse; },
    addEventListener: (_type: string, listener: () => void) => { listeners.add(listener); },
    removeEventListener: (_type: string, listener: () => void) => { listeners.delete(listener); },
  } as MediaQueryList : original(query));
});
const changePointer = (value: boolean) => act(() => { coarse = value; for (const listener of listeners) listener(); });
const active = () => screen.getByRole("tab", { selected: true }).textContent;

test("a remembered phone guide on coarse input opens the first tab with no guide entry or body", () => {
  coarse = true;
  useDialogStore.getState().open("settings", { tab: "apps" });
  render(<TestWorkspace><SettingsBody /></TestWorkspace>);
  expect(screen.queryByRole("tab", { name: "Phone" })).toBeNull();
  expect(document.querySelector("[data-app-guide]")).toBeNull();
  expect(active()).toBe("General");
  expect(useDialogStore.getState().settingsTab).toBe("general");
});

test("changing the primary pointer replaces an open guide and does not resurrect it on PC or reopening", async () => {
  useDialogStore.getState().open("settings", { tab: "apps" });
  const view = render(<TestWorkspace><SettingsBody /></TestWorkspace>);
  expect(document.querySelector("[data-app-guide]")).toBeTruthy();
  changePointer(true);
  expect(active()).toBe("General");
  // The guide stands until General is read.
  await waitFor(() => expect(document.querySelector("[data-app-guide]")).toBeNull());
  changePointer(false);
  expect(screen.getByRole("tab", { name: "Phone" })).toBeTruthy();
  expect(active()).toBe("General");
  expect(useDialogStore.getState().settingsTab).toBe("general");
  view.unmount();
  expect(listeners.size).toBe(0);
  useDialogStore.getState().close();
  useDialogStore.getState().open("settings");
  render(<TestWorkspace><SettingsBody /></TestWorkspace>);
  expect(active()).toBe("General");
});

test("later tab requests follow availability and retain the server draft", () => {
  coarse = true;
  const data = screenData();
  useDialogStore.getState().open("settings", { tab: "ai" });
  render(<TestWorkspace data={data}><SettingsBody /></TestWorkspace>);
  const draft = document.querySelector('[role="tabpanel"][data-state="active"]');
  expect(active()).toBe("Agents");
  act(() => useDialogStore.getState().open("settings", { tab: "apps" }));
  expect(active()).toBe("General");
  expect(document.querySelector("[data-app-guide]")).toBeNull();
  act(() => useDialogStore.getState().open("settings", { tab: "notifications" }));
  expect(active()).toBe("Notifications");
  expect(draft?.isConnected).toBe(true);
  changePointer(false);
  act(() => useDialogStore.getState().open("settings", { tab: "apps" }));
  expect(active()).toBe("Phone");
  expect(document.querySelector("[data-app-guide]")).toBeTruthy();
});

test("a change in input preserves another selected tab", () => {
  useDialogStore.getState().open("settings", { tab: "notifications" });
  render(<TestWorkspace><SettingsBody /></TestWorkspace>);
  changePointer(true);
  expect(active()).toBe("Notifications");
  changePointer(false);
  expect(active()).toBe("Notifications");
});

test("settings already open and sent to a part of another tab take the focus there", async () => {
  useDialogStore.getState().open("settings", { tab: "snippets" });
  render(<TestWorkspace><SettingsBody /></TestWorkspace>);
  act(() => useDialogStore.getState().open("settings", { tab: "notifications", focus: "notifications" }));
  await waitFor(() => expect(document.activeElement?.id).toBe("settings-notifications"));
});

test("a tab the keyboard reaches past the row's end is scrolled into view", () => {
  useDialogStore.getState().open("settings", { tab: "general" });
  render(<TestWorkspace><SettingsBody /></TestWorkspace>);
  const tab = screen.getByRole("tab", { name: "Resources" }), row = tab.closest<HTMLElement>("[role=tablist]")!;
  vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 40));
  vi.spyOn(tab, "getBoundingClientRect").mockReturnValue(new DOMRect(260, 0, 80, 36));
  row.scrollLeft = 0;
  act(() => tab.focus());
  expect(row.scrollLeft).toBe(40);
});
