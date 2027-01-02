import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { activateLocale, i18n, startI18n } from "@alpacawork/i18n";
import type { DesktopRemoved } from "@alpacawork/contract";
import { DesktopRemovedDialog } from "../src/features/desktop-removed/DesktopRemovedDialog";
import { GeneralSettingsTab } from "../src/features/panels/PersonalSettingsTab";
import { queryClient } from "../src/data/query-client";
import { TestWorkspace } from "./fixtures";
import { desktopBridge } from "./desktop-shell-fixture";

const text = (key: string) => i18n.t(`panels:desktopRemoved.${key}`);
const asking = (blocked: "agents" | "updating" | "failed" | null = null): DesktopRemoved => ({ state: "asking", blocked });
let status: DesktopRemoved, sent: unknown[], stopped: boolean;

beforeAll(async () => { startI18n(); await activateLocale("en"); });
beforeEach(() => {
  sent = []; stopped = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url).split("?")[0] !== "/api/desktop-removed") return Response.json({});
    if (stopped) throw new TypeError("Failed to fetch");
    if (init?.method === "POST") { sent.push(JSON.parse(String(init.body))); status = { state: "removing" }; }
    return Response.json(status);
  });
});
afterEach(() => { cleanup(); queryClient.clear(); vi.restoreAllMocks(); delete window.alpacaworkDesktop; });
const open = () => render(<TestWorkspace><DesktopRemovedDialog /></TestWorkspace>);

test("it asks with the data kept, and sends what the person chose", async () => {
  status = asking();
  open();
  const data = await screen.findByRole("checkbox", { name: new RegExp(text("deleteData")) });
  expect((data as HTMLInputElement).checked).toBe(false);
  expect(screen.getByText("/fixture")).toBeTruthy();
  fireEvent.click(data);
  expect(screen.getByText(text("dataLost"))).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: text("remove") }));
  expect(await screen.findByText(text("removingTitle"))).toBeTruthy();
  expect(sent).toEqual([{ answer: "remove", deleteData: true, stopAgents: false }]);
  // The server is gone: this page is the only one left to say how it ends.
  stopped = true;
  expect(await screen.findByText(text("stoppedTitle"), undefined, { timeout: 3000 })).toBeTruthy();
  expect(screen.getByText(text("dataGoes"))).toBeTruthy();
  expect(screen.getByRole("link", { name: text("guide") })).toBeTruthy();
});

test("working agents are stopped only by the button that says so; what is in the way leads back to the question", async () => {
  status = asking("agents");
  open();
  fireEvent.click(await screen.findByRole("button", { name: text("stopAndRemove") }));
  await screen.findByText(text("removingTitle"));
  expect(sent).toEqual([{ answer: "remove", deleteData: false, stopAgents: true }]);
  cleanup(); queryClient.clear();
  status = asking("failed");
  open();
  expect((await screen.findByRole("link", { name: text("guide") })).getAttribute("href")).toMatch(/docs\/manage\.md/);
  expect(screen.getByText("/fixture")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: text("back") }));
  expect(screen.getByRole("checkbox")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: text("keep") }));
  await vi.waitFor(() => expect(sent.at(-1)).toEqual({ answer: "keep" }));
});

test("only the desktop app's settings open its uninstall window", async () => {
  const label = i18n.t("panels:settings.desktopUninstall.open");
  const view = render(<TestWorkspace><GeneralSettingsTab /></TestWorkspace>);
  expect(screen.queryByRole("button", { name: label })).toBeNull();
  view.unmount();
  const openUninstall = vi.fn(async () => { throw new Error("fixture"); });
  window.alpacaworkDesktop = { ...desktopBridge({} as never), openUninstall };
  render(<TestWorkspace><GeneralSettingsTab /></TestWorkspace>);
  fireEvent.click(screen.getByRole("button", { name: label }));
  expect(await screen.findByText(i18n.t("panels:settings.desktopUninstall.openFailed"))).toBeTruthy();
  expect(openUninstall).toHaveBeenCalledOnce();
});
