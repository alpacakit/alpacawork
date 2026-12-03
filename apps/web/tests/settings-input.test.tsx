import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { SettingsBody } from "../src/features/panels/SettingsDialog";
import { useDialogStore } from "../src/state/dialog-store";
import { queryClient } from "../src/data/query-client";
import { screenData, TestWorkspace } from "./fixtures";

vi.mock("../src/data/mobile-access", () => ({ useMobileAccess: () => ({
  data: { status: "serving", publicUrl: null }, isPending: false, isError: false,
}) }));
beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => { cleanup(); queryClient.clear(); delete window.alpacaworkDesktop; });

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
  render(<TestWorkspace><SettingsBody initialTab="apps" /></TestWorkspace>);
  expect(screen.queryByRole("tab", { name: "App & phone" })).toBeNull();
  expect(document.querySelector("[data-app-guide]")).toBeNull();
  expect(active()).toBe("AI");
  expect(useDialogStore.getState().settingsTab).toBe("ai");
});

test("changing the primary pointer replaces an open guide and does not resurrect it on PC or reopening", () => {
  const view = render(<TestWorkspace><SettingsBody initialTab="apps" /></TestWorkspace>);
  expect(document.querySelector("[data-app-guide]")).toBeTruthy();
  changePointer(true);
  expect(active()).toBe("AI");
  expect(document.querySelector("[data-app-guide]")).toBeNull();
  changePointer(false);
  expect(screen.getByRole("tab", { name: "App & phone" })).toBeTruthy();
  expect(active()).toBe("AI");
  expect(useDialogStore.getState().settingsTab).toBe("ai");
  view.unmount();
  expect(listeners.size).toBe(0);
  render(<TestWorkspace><SettingsBody initialTab={useDialogStore.getState().settingsTab} /></TestWorkspace>);
  expect(active()).toBe("AI");
});

test("later tab requests follow availability and retain the server draft", () => {
  coarse = true;
  const data = screenData();
  const view = render(<TestWorkspace data={data}><SettingsBody initialTab="ai" request={1} /></TestWorkspace>);
  const draft = document.querySelector('[role="tabpanel"][data-state="active"]');
  expect(active()).toBe("AI");
  view.rerender(<TestWorkspace data={data}><SettingsBody initialTab="apps" request={2} /></TestWorkspace>);
  expect(active()).toBe("AI");
  expect(document.querySelector("[data-app-guide]")).toBeNull();
  view.rerender(<TestWorkspace data={data}><SettingsBody initialTab="notifications" request={3} /></TestWorkspace>);
  expect(active()).toBe("Notifications");
  expect(draft?.isConnected).toBe(true);
  changePointer(false);
  view.rerender(<TestWorkspace data={data}><SettingsBody initialTab="apps" request={4} /></TestWorkspace>);
  expect(active()).toBe("App & phone");
  expect(document.querySelector("[data-app-guide]")).toBeTruthy();
});

test("a change in input preserves another selected tab", () => {
  render(<TestWorkspace><SettingsBody initialTab="notifications" /></TestWorkspace>);
  changePointer(true);
  expect(active()).toBe("Notifications");
  changePointer(false);
  expect(active()).toBe("Notifications");
});


test("the desktop window offers its connection settings in place of browser installation guidance", () => {
  const openConnectionSettings = vi.fn(async () => {});
  window.alpacaworkDesktop = { openConnectionSettings };
  render(<TestWorkspace><SettingsBody initialTab="general" /></TestWorkspace>);

  expect(screen.queryByRole("tab", { name: "App & phone" })).toBeNull();
  expect(screen.getByRole("tab", { name: "Server update" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Change server URL" }));
  expect(openConnectionSettings).toHaveBeenCalledWith("en");
});
