import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { adapterCatalog, DEFAULT_LIMITS, SKILL_OFFERS } from "@alpacawork/contract";
import type { DesktopUpdateState, DesktopUpdatesBridge, DesktopWorkspaceBridge } from "@alpacawork/contract/desktop-workspace";
import { activateLocale, i18n, startI18n } from "@alpacawork/i18n";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { queryClient } from "../src/data/query-client";
import { SettingsDialog } from "../src/features/panels/SettingsDialog";
import { UpdateMark, useGearLabel } from "../src/features/update/UpdateView";
import { APP_VERSION } from "../src/lib/app-version";
import { notify, useToasts } from "../src/lib/notify";
import { TestWorkspace } from "./fixtures";

const desktopVersion = "0.2.0";
const ready = { kind: "ready", version: "0.2.1", overdue: false, manualDownloadUrl: null } as const;
const installed: DesktopUpdateState = { version: desktopVersion, automatic: true, supportsAutoInstall: true, checkOverdue: false, phase: { kind: "current" } };
const legacy: DesktopWorkspaceBridge = { openConnectionSettings: async () => {}, registerLeaveCheck: () => () => {} };
const update = (key: string) => i18n.t(`panels:update.${key}`);
const updateTab = () => i18n.t("panels:settings.tabs.update");

beforeAll(async () => { startI18n(); await activateLocale("en"); });
beforeEach(() => {
  const config = { hash: "a".repeat(64), limits: DEFAULT_LIMITS, agentsText: "agents: {}\n", agents: {}, catalog: adapterCatalog() };
  const responses: Record<string, unknown> = {
    "/api/update/status": { kind: "managed", phase: { kind: "current" }, automatic: true, checkOverdue: false, completion: null },
    "/api/commands/config/get": config,
    "/api/commands/config/inspect": config,
    "/api/telemetry/status": { state: "blocked", blockedBy: "fixture", digest: null, id: null },
    "/api/environment-file": { path: "/fixture-home/.config/alpacawork/env", state: "absent", applied: 0, skipped: [] },
    "/api/skills": { place: "/fixture-home/.agents/skills", job: null,
      skills: SKILL_OFFERS.map(({ name }) => ({ name, installed: false, available: "unknown", claudeLink: "none", installedAt: null })) },
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    const path = String(url).split("?")[0]!;
    if (path in responses) return Response.json(responses[path]);
    throw new Error(`Unexpected settings request: ${String(url)}`);
  });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  for (const toast of useToasts.getState().toasts) notify.dismiss(toast.id);
  delete window.alpacaworkDesktop;
});

function pendingResult<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(finish => { resolve = finish; });
  return { promise, resolve };
}

function workspaceBridge() {
  const initial = pendingResult<DesktopUpdateState>();
  let send: (state: DesktopUpdateState) => void;
  const unsubscribe = vi.fn();
  const updates = {
    read: vi.fn(() => initial.promise),
    subscribe: vi.fn((listener: (state: DesktopUpdateState) => void) => { send = listener; return unsubscribe; }),
    check: vi.fn(async () => installed),
    setAutomatic: vi.fn(async (enabled: boolean) => {
      const state = { ...installed, phase: ready, automatic: enabled };
      send(state);
      return state;
    }),
    applyNow: vi.fn(async () => {}),
    openDownload: vi.fn(async () => {}),
  } satisfies DesktopUpdatesBridge;
  window.alpacaworkDesktop = { ...legacy, updates };
  return { updates, initial, emit: (state: DesktopUpdateState) => act(() => send(state)), unsubscribe };
}

function Gear() {
  return <button aria-label={useGearLabel()}><UpdateMark /></button>;
}
function settings() {
  return render(<TestWorkspace><Gear /><SettingsDialog initialTab="update" /></TestWorkspace>);
}

test("desktop settings share one update feed, and an early push wins over the pending read", async () => {
  const { updates, initial, emit, unsubscribe } = workspaceBridge();
  const view = settings();
  const server = await screen.findByRole("region", { name: update("serverTitle") });
  const app = screen.getByRole("region", { name: update("desktop.title") });
  expect(screen.getByRole("tab", { name: updateTab() })).toBeTruthy();
  expect(screen.getByText(`Server ${APP_VERSION}`)).toBeTruthy();
  expect(await within(server).findByRole("switch", { name: update("automaticServer") })).toBeTruthy();
  expect(within(server).getByRole("heading", { name: update("page.targets"), level: 5 })).toBeTruthy();

  emit({ ...installed, phase: ready });
  await act(async () => initial.resolve(installed));
  expect(screen.getByText(`App ${desktopVersion} · Server ${APP_VERSION}`)).toBeTruthy();
  expect(within(app).getByText(update("desktop.autoIdle"))).toBeTruthy();
  const restart = within(app).getByRole("button", { name: update("desktop.restartNow") });
  const pending = pendingResult<void>();
  updates.applyNow.mockReturnValueOnce(pending.promise);
  fireEvent.click(restart);
  fireEvent.click(restart);
  expect(updates.applyNow).toHaveBeenCalledOnce();
  expect(restart.getAttribute("aria-disabled")).toBe("true");
  expect(within(server).getByRole("switch", { name: update("automaticServer") }).hasAttribute("disabled")).toBe(false);
  await act(async () => pending.resolve());

  const toggle = within(app).getByRole("switch", { name: update("desktop.automatic") });
  await act(async () => fireEvent.click(toggle));
  expect(updates.setAutomatic).toHaveBeenCalledWith(false);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(document.querySelector("[data-update-mark='available']")).toBeTruthy();
  expect(updates.subscribe).toHaveBeenCalledOnce();
  expect(updates.read).toHaveBeenCalledOnce();
  view.unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test("the desktop card offers Linux download, permanent failure retry and overdue check as appropriate", async () => {
  const { updates, initial, emit } = workspaceBridge();
  settings();
  await act(async () => initial.resolve(installed));
  expect(screen.getByText(`App ${desktopVersion} · Server ${APP_VERSION}`)).toBeTruthy();
  const app = within(screen.getByRole("region", { name: update("desktop.title") }));
  const linux = { ...installed, supportsAutoInstall: false, phase: { ...ready, manualDownloadUrl: "https://example.invalid/release" } };
  emit(linux);
  expect(app.queryByRole("switch")).toBeNull();
  await act(async () => fireEvent.click(app.getByRole("button", { name: update("desktop.download") })));
  expect(updates.openDownload).toHaveBeenCalledOnce();

  emit({ ...installed, phase: { kind: "failed", version: ready.version, code: "not-in-applications" } });
  expect(app.getByText(update("desktop.notInApplications"))).toBeTruthy();
  expect(document.querySelector("[data-update-mark='attention']")).toBeTruthy();
  const network = { ...installed, checkOverdue: true, phase: { kind: "failed", version: null, code: "network" } } as const;
  updates.check.mockImplementationOnce(async () => { emit(network); return network; });
  await act(async () => fireEvent.click(app.getByRole("button", { name: update("retry") })));
  expect(useToasts.getState().toasts.map(toast => toast.text)).toContain(update("checkFailed"));
  expect(document.querySelector("[data-update-mark]")).toBeNull();
  expect(app.getByText(update("card.checkOverdue"))).toBeTruthy();
  await act(async () => fireEvent.click(app.getByRole("button", { name: update("checkNow") })));
  expect(updates.check).toHaveBeenCalledTimes(2);
});

test.each([
  { environment: "browser or PWA", bridge: undefined, footer: `alpacawork ${APP_VERSION}` },
  { environment: "older desktop app", bridge: legacy, footer: `Server ${APP_VERSION}` },
])("$environment keeps its single server card and version line", async ({ bridge, footer }) => {
  window.alpacaworkDesktop = bridge;
  settings();
  expect(await screen.findByRole("switch", { name: update("automatic") })).toBeTruthy();
  expect(screen.getByRole("tab", { name: bridge ? update("serverTitle") : updateTab() })).toBeTruthy();
  expect(screen.getByText(footer, { selector: "[data-version-line]" })).toBeTruthy();
  expect(document.querySelector("[data-desktop-update-section]")).toBeNull();
  expect(document.querySelectorAll("[data-update-card]")).toHaveLength(1);
});
