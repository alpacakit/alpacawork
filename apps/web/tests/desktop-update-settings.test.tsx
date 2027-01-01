import { useDialogStore } from "../src/state/dialog-store";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { adapterCatalog, DEFAULT_LIMITS, SKILL_OFFERS } from "@alpacawork/contract";
import type { DesktopUpdateState, DesktopUpdatesBridge } from "@alpacawork/contract/desktop-workspace";
import { activateLocale, i18n, startI18n } from "@alpacawork/i18n";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { queryClient } from "../src/data/query-client";
import { SettingsDialog } from "./settings-fixture";
import { UpdateMark, useGearLabel } from "../src/features/update/UpdateView";
import { APP_VERSION } from "../src/lib/app-version";
import { notify, useToasts } from "../src/lib/notify";
import { scopedAnswer } from "./scoped-fixture";
import { TestWorkspace } from "./fixtures";
import { desktopBridge, desktopCurrent as installed } from "./desktop-shell-fixture";

const desktopVersion = installed.version;
const ready = { kind: "ready", version: "0.2.1", overdue: false, manualDownloadUrl: null } as const;
const update = (key: string) => i18n.t(`panels:update.${key}`);
const updateTab = () => i18n.t("panels:settings.tabs.update");

beforeAll(async () => { startI18n(); await activateLocale("en"); });
let skillsFail = false;
beforeEach(() => {
  skillsFail = false;
  const config = { hash: "a".repeat(64), limits: DEFAULT_LIMITS, agentsText: "agents: {}\n", agents: {}, catalog: adapterCatalog() };
  const responses: Record<string, unknown> = {
    "/api/update/status": { kind: "managed", phase: { kind: "current" }, automatic: true, checkOverdue: false, checkedAt: null, completion: null },
    "/api/commands/config/get": config,
    "/api/commands/scoped-settings/get": scopedAnswer(null),
    "/api/telemetry/status": { state: "blocked", blockedBy: "fixture", digest: null, id: null },
    "/api/environment-file": { path: "/fixture-home/.alpacawork/config/env", state: "absent", applied: 0, skipped: [] },
    "/api/skills": { place: "/fixture-home/.agents/skills", job: null,
      skills: SKILL_OFFERS.map(({ name }) => ({ name, installed: false, available: "unknown", claudeLink: "none", installedAt: null, updatesWithApp: false, asBundled: false, failed: null })) },
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    const path = String(url).split("?")[0]!;
    if (path === "/api/skills" && skillsFail) throw new TypeError("fixture: skills unreachable");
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
  window.alpacaworkDesktop = desktopBridge(updates);
  return { updates, initial, emit: (state: DesktopUpdateState) => act(() => send(state)), unsubscribe };
}

function Gear() {
  return <button aria-label={useGearLabel()}><UpdateMark /></button>;
}
function settings() {
  useDialogStore.getState().open("settings", { tab: "general" });
  return render(<TestWorkspace><Gear /><SettingsDialog /></TestWorkspace>);
}

test("desktop settings share one update feed, and an early push wins over the pending read", async () => {
  const { updates, initial, emit, unsubscribe } = workspaceBridge();
  const view = settings();
  expect(screen.getByText(`Server ${APP_VERSION}`)).toBeTruthy();
  emit({ ...installed, phase: ready });
  await act(async () => initial.resolve(installed));
  expect(screen.getByText(`App ${desktopVersion} · Server ${APP_VERSION}`)).toBeTruthy();
  act(() => useDialogStore.getState().showSettingsTab("update"));
  const server = await screen.findByRole("region", { name: update("serverTitle") });
  const app = screen.getByRole("region", { name: update("desktop.title") });
  expect(screen.getByRole("tab", { name: updateTab() })).toBeTruthy();
  expect(await within(server).findByRole("switch", { name: update("automaticServer") })).toBeTruthy();
  expect(screen.getAllByRole("heading", { level: 2 }).filter(heading => heading.closest("[data-settings-update]")).map(heading => heading.textContent))
    .toEqual([update("serverTitle"), update("desktop.title")]);
  const targets = await within(server).findByRole("button", { name: new RegExp(`^${update("page.targets")}`) });
  expect(targets.getAttribute("aria-expanded")).toBe("false");
  expect(targets.textContent).toContain(update("page.targetsSummary"));
  fireEvent.click(targets);
  expect(within(server).getByText(update("page.app"))).toBeTruthy();
  expect(within(server).getByText("alpacawork", { selector: "[data-update-skill-name]" })).toBeTruthy();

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
  act(() => useDialogStore.getState().showSettingsTab("update"));
  const app = within(await screen.findByRole("region", { name: update("desktop.title") }));
  const linux = { ...installed, supportsAutoInstall: false, phase: { ...ready, manualDownloadUrl: "https://example.invalid/release" } };
  emit(linux);
  expect(app.queryByRole("switch")).toBeNull();
  await act(async () => fireEvent.click(app.getByRole("button", { name: update("desktop.download") })));
  expect(updates.openDownload).toHaveBeenCalledOnce();

  emit({ ...installed, phase: { kind: "failed", version: ready.version, code: "not-in-applications" } });
  expect(app.getByText(update("desktop.notInApplications"))).toBeTruthy();
  expect(app.queryByRole("button", { name: update("retry") })).toBeNull();
  expect(document.querySelector("[data-update-mark='attention']")).toBeTruthy();

  emit({ ...installed, phase: { kind: "failed", version: ready.version, code: "signature" } });
  expect(app.getByText(update("desktop.signature"))).toBeTruthy();
  const network = { ...installed, checkOverdue: true, phase: { kind: "failed", version: null, code: "network" } } as const;
  updates.check.mockImplementationOnce(async () => { emit(network); return network; });
  await act(async () => fireEvent.click(app.getByRole("button", { name: update("retry") })));
  expect(useToasts.getState().toasts.map(toast => toast.text)).toContain(update("checkFailed"));
  expect(document.querySelector("[data-update-mark]")).toBeNull();
  expect(app.getByText(update("card.checkOverdue"))).toBeTruthy();
  await act(async () => fireEvent.click(app.getByRole("button", { name: update("checkNow") })));
  expect(updates.check).toHaveBeenCalledTimes(2);
});

test("a browser or PWA keeps its single server card and version line", async () => {
  settings();
  expect(screen.getByText(`alpacawork ${APP_VERSION}`, { selector: "[data-version-line]" })).toBeTruthy();
  act(() => useDialogStore.getState().showSettingsTab("update"));
  expect(await screen.findByRole("switch", { name: update("automatic") })).toBeTruthy();
  expect(screen.getByRole("tab", { name: updateTab() })).toBeTruthy();
  expect(document.querySelector("[data-desktop-update-section]")).toBeNull();
  expect(document.querySelectorAll("[data-update-card]")).toHaveLength(1);
});

test("the overwrite warning stays while the skills cannot be read, and the opened row offers to read them again", async () => {
  skillsFail = true;
  settings();
  act(() => useDialogStore.getState().showSettingsTab("update"));
  const server = await screen.findByRole("region", { name: update("serverTitle") });
  const targets = await within(server).findByRole("button", { name: new RegExp(`^${update("page.targets")}`) });
  expect(targets.textContent).toContain(update("page.targetsSummary"));
  fireEvent.click(targets);
  expect(await within(server).findByText(i18n.t("panels:settings.skills.loadError"), {}, { timeout: 15_000 })).toBeTruthy();
  expect(targets.textContent).toContain(update("page.targetsSummary"));
  skillsFail = false;
  await act(async () => fireEvent.click(within(server).getByRole("button", { name: i18n.t("retry") })));
  expect(await within(server).findByText("alpacawork", { selector: "[data-update-skill-name]" })).toBeTruthy();
}, 20_000);
