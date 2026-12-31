import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { activateLocale, i18n, startI18n } from "@alpacawork/i18n";

import type { UpdatePhase, UpdateStatus } from "@alpacawork/contract";
import { presentUpdates } from "../src/features/update/update-presentation";

const state = vi.hoisted(() => ({ status: { kind: "unmanaged" } as import("@alpacawork/contract").UpdateStatus, reloadRequired: false }));
vi.mock("../src/features/update/update-state", async (original) => {
  const real = await original<typeof import("../src/features/update/update-state")>();
  return { ...real, useUpdatePresentation: () => presentUpdates(state), pressUpdate: vi.fn(), retryUpdate: vi.fn(), continueUpdate: vi.fn(),
    approveStart: vi.fn(), checkForUpdate: vi.fn() };
});
import { approveStart, checkForUpdate, continueUpdate, pressUpdate, retryUpdate, useUpdateLocal, type Confirmation } from "../src/features/update/update-state";
import { UpdateCard, UpdateConfirmDialog, UpdateMark, VersionLine, useGearLabel } from "../src/features/update/UpdateView";
import { APP_VERSION } from "../src/lib/app-version";

const managed = (phase: UpdatePhase, automatic = false, checkOverdue = false) =>
  ({ kind: "managed", phase, automatic, checkOverdue, checkedAt: null, completion: null } as const satisfies UpdateStatus);
const offered = { candidateId: "c1", version: "0.10.0", runs: 0, requiresNoRuns: false };
const available = (extra: Partial<typeof offered> = {}) => managed({ kind: "available", ...offered, ...extra });
const phase = () => state.status.kind === "managed" ? state.status.phase : undefined;
const opId = "4f9c2c1e-8a8b-4a43-9a4d-6f1d2f0b9c11";
beforeAll(async () => { startI18n(); await activateLocale("ja"); });
beforeEach(() => { useUpdateLocal.setState({ confirm: null, sending: false }); state.reloadRequired = false; vi.clearAllMocks(); });
const update = (key: string) => i18n.t(`panels:update.${key}`);
const d = (c: string) => c.repeat(64);
const start = (extra: object = {}): Confirmation => ({ at: { root: "/fixture", boundary: undefined }, version: "0.10.0", runs: 0,
  requiresNoRuns: false, skills: ["alpacawork"], request: { opId, candidateId: "c1", reviewDigest: d("a") }, ...extra });
const open = (confirmation: Confirmation) => act(() => useUpdateLocal.setState({ confirm: confirmation }));
afterEach(cleanup);
function Gear() { return <span data-gear>{useGearLabel()}</span>; }
const Places = () => <><UpdateMark /><UpdateCard inSettings /><UpdateConfirmDialog /><VersionLine /></>;

test("nothing to start: no mark, the card says this is the latest with nothing to press; the version stays at the foot", () => {
  state.status = { kind: "unmanaged" };
  const { container } = render(<Places />);
  expect(container.querySelector("[data-update-mark]")).toBeNull();
  expect(container.querySelector("[data-update-action]")).toBeNull();
  expect(container.querySelector("[data-update-state]")?.textContent).toContain(update("card.latest"));
  expect(container.querySelector("[data-version-line]")?.textContent).toBe(`alpacawork ${APP_VERSION}`);
});

test("a version to start: the ↓ mark, a line naming it beside the running one with its notes, and Update, whose press goes to the review first", () => {
  state.status = available({ runs: 2 });
  const { container } = render(<><Places /><Gear /></>);
  expect(container.querySelector("[data-update-mark]")?.getAttribute("data-update-mark")).toBe("available");
  expect(container.querySelector("[data-gear]")?.textContent).toBe(i18n.t("chrome:appBar.settingsUpdate.available", { version: "0.10.0" }));
  expect(container.querySelector("[data-update-state]")?.textContent).toContain(update("card.available"));
  expect(container.querySelector("[data-update-state]")?.textContent).toContain(`alpacawork ${APP_VERSION}0.10.0`);
  expect(container.querySelector("[data-update-notes]")?.getAttribute("href")).toBe("https://github.com/alpacakit/alpacawork/releases/tag/v0.10.0");
  fireEvent.click(screen.getByRole("button", { name: update("start") }));
  expect(pressUpdate).toHaveBeenCalledWith(phase());
});

test("a version refused while agents work says so before any press, offers the coordinator's pause instruction to copy instead of Update until none works, and its confirmation says why", async () => {
  state.status = available({ runs: 2, requiresNoRuns: true });
  let copied = "";
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied = text; } } });
  const first = render(<Places />);
  expect(first.container.querySelector("[data-update-card]")?.getAttribute("data-update-card")).toBe("available");
  expect(first.container.querySelector("[data-update-action]")).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: update("copyPause") })); });
  expect(copied).toBe(i18n.t("panels:update.pauseInstruction", { version: offered.version }));
  first.unmount();
  state.status = available({ runs: 0, requiresNoRuns: true });
  render(<Places />);
  expect(screen.queryByRole("button", { name: update("copyPause") })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: update("start") }));
  expect(pressUpdate).toHaveBeenCalledWith(phase());
  open(start({ requiresNoRuns: true }));
  expect(document.querySelector("[data-update-body]")?.textContent).toContain(update("confirm.bodyNoRuns"));
});

test("Cancel sends nothing and changes no setting", () => {
  state.status = available();
  render(<Places />);
  open(start());
  fireEvent.click(screen.getByRole("button", { name: update("confirm.cancel") }));
  expect(document.querySelector("[data-update-confirm]")).toBeNull();
  expect(useUpdateLocal.getState().confirm).toBeNull();
  expect(approveStart).not.toHaveBeenCalled();
});

test("automatic waiting offers Update now or Stop instructions, with an explanation after 24 hours", () => {
  state.status = managed({ ...offered, kind: "ready", overdue: false }, true);
  const { container, rerender } = render(<Places />);
  expect(container.querySelector("[data-update-mark]")).toBeNull();
  expect(screen.getByText(update("card.autoAway"))).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: update("startNow") }));
  expect(pressUpdate).toHaveBeenCalledWith(phase());

  state.status = managed({ ...offered, kind: "ready", requiresNoRuns: true, overdue: true, runs: 2 }, true);
  rerender(<Places />);
  expect(screen.getByText(update("card.overdue"))).toBeTruthy();
  expect(screen.getByRole("button", { name: update("copyPause") })).toBeTruthy();
  expect(screen.queryByRole("button", { name: update("startNow") })).toBeNull();
});

test("the latest running can be checked for a newer one, and says when it last was", () => {
  state.status = { ...managed({ kind: "current" }), checkedAt: "2020-01-02T03:04:00Z" };
  const { container } = render(<Places />);
  expect(container.querySelector("[data-update-card]")?.textContent).toMatch(/01\/0[23]/);
  fireEvent.click(screen.getByRole("button", { name: update("checkNow") }));
  expect(checkForUpdate).toHaveBeenCalledOnce();
});

test("the prolonged check failure appears within the card with Check now and leaves the gear clear", () => {
  state.status = managed({ kind: "current" }, true, true);
  const { container } = render(<Places />);
  expect(container.querySelector("[data-update-mark]")).toBeNull();
  expect(screen.getByText(update("card.checkOverdue"))).toBeTruthy();
  expect(screen.queryByText(update("card.latest"))).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: update("checkNow") }));
  expect(checkForUpdate).toHaveBeenCalledOnce();
});

test("a page waiting to reload offers Reload with the reload mark", () => {
  state.status = managed({ kind: "current" }, true);
  state.reloadRequired = true;
  const { container } = render(<Places />);
  expect(screen.getByRole("button", { name: update("reload") })).toBeTruthy();
  expect(container.querySelector("[data-update-mark]")?.getAttribute("data-update-mark")).toBe("reload");
});

test("applying and recovering: the ring mark, one phrase and nothing to press", () => {
  for (const kind of ["applying", "recovering"] as const) {
    state.status = managed({ kind, version: "0.10.0" });
    const { container, unmount } = render(<Places />);
    expect(container.querySelector("[data-update-mark]")?.getAttribute("data-update-mark")).toBe("busy");
    expect(container.querySelector("[data-update-state]")?.textContent).toContain(update(`card.${kind}`));
    expect(container.querySelector("[data-update-action]")).toBeNull();
    unmount();
  }
});

test("the one confirmation: from which version to which, the working agents, no way back, the skills it overwrites by name; Update sends it", () => {
  state.status = available({ runs: 2 });
  render(<Places />);
  const confirmation = start({ runs: 2, skills: ["alpacawork", "alpacawork-betterquality"] });
  open(confirmation);
  const dialog = document.querySelector("[data-update-confirm]")!;
  expect(within(dialog as HTMLElement).getByRole("heading").textContent).toContain("0.10.0");
  expect(dialog.querySelector("[data-update-from]")?.textContent).toContain(i18n.t("panels:update.confirm.from", { current: APP_VERSION, version: confirmation.version }));
  expect(dialog.querySelector("[data-update-body]")?.textContent).toContain(i18n.t("panels:update.confirm.noReturn", { current: APP_VERSION }));
  expect(dialog.querySelector("[data-update-body]")?.textContent).toContain(i18n.t("panels:update.confirm.bodyRuns", { count: confirmation.runs }));
  for (const skill of confirmation.skills)
    expect(dialog.querySelector("[data-update-overwrite]")?.textContent).toContain(skill);
  fireEvent.click(document.querySelector("[data-update-submit]")!);
  expect(approveStart).toHaveBeenCalledWith(confirmation);
});

test("failed: the ! mark, the next step for its kind of fault, that the current version keeps working, and Try again on the same candidate", () => {
  state.status = managed({ kind: "failed", candidateId: "c1", version: "0.10.0", category: "other" });
  const { container, rerender } = render(<Places />);
  expect(container.querySelector("[data-update-mark]")?.getAttribute("data-update-mark")).toBe("attention");
  expect(container.querySelector("[data-update-state]")?.textContent).toContain(update("card.failed"));
  expect(container.querySelector("[data-update-state]")?.textContent).toContain(update("card.failedBody.other"));
  fireEvent.click(screen.getByRole("button", { name: update("retry") }));
  expect(retryUpdate).toHaveBeenCalledWith(phase());
  state.status = managed({ ...(phase() as Extract<UpdatePhase, { kind: "failed" }>), category: "network" });
  rerender(<Places />);
  expect(container.querySelector("[data-update-state]")?.textContent).toContain(update("card.failedBody.network"));
  state.status = managed({ ...(phase() as Extract<UpdatePhase, { kind: "failed" }>), category: "disk" });
  rerender(<Places />);
  expect(container.querySelector("[data-update-state]")?.textContent).toContain(update("card.failedBody.disk"));
});

test("a switch refused for unfinished Runs explains when to retry the same candidate and offers the pause instruction", async () => {
  state.status = managed({ kind: "failed", candidateId: "c1", version: "0.10.0", category: "other", runConflict: { reason: "database", runs: 3 } });
  const { container, rerender } = render(<Places />);
  expect(container.querySelector("[data-update-state]")?.textContent).toContain(i18n.t("panels:update.card.runsActiveBody", { count: 3 }));
  expect(screen.getByRole("button", { name: update("copyPause") })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: update("retry") }));
  expect(retryUpdate).toHaveBeenCalledWith(phase());
  try {
    await act(async () => { await activateLocale("en"); });
    expect(container.querySelector("[data-update-state]")?.textContent).toContain(i18n.t("panels:update.card.runsActiveBody", { count: 3 }));
    state.status = managed({ ...(phase() as Extract<UpdatePhase, { kind: "failed" }>), runConflict: { reason: "database", runs: 1 } });
    rerender(<Places />);
    expect(container.querySelector("[data-update-state]")?.textContent).toContain(i18n.t("panels:update.card.runsActiveBody", { count: 1 }));
  } finally { await act(async () => { await activateLocale("ja"); }); }
});

test("needing attention: the ! mark, one phrase (the version, or the new version when not known) and Continue", () => {
  state.status = managed({ kind: "attention", opId, version: "0.10.0" });
  const first = render(<><Places /><Gear /></>);
  expect(first.container.querySelector("[data-update-mark]")?.getAttribute("data-update-mark")).toBe("attention");
  expect(first.container.querySelector("[data-gear]")?.textContent).toBe(i18n.t("chrome:appBar.settingsUpdate.attention"));
  expect(first.container.querySelector("[data-update-state]")?.textContent).toContain(update("card.attention"));
  fireEvent.click(screen.getByRole("button", { name: update("continue") }));
  expect(continueUpdate).toHaveBeenCalledWith(phase());
  first.unmount();
  state.status = managed({ kind: "attention", opId: null, version: null });
  const second = render(<Places />);
  expect(second.container.querySelector("[data-update-state]")?.textContent).toContain(update("card.attentionBody"));
});

test("while a press is answered its button keeps the keyboard's focus: it says it is busy and ignores presses", () => {
  state.status = managed({ kind: "attention", opId, version: "0.10.0" });
  render(<Places />);
  const button = screen.getByRole("button", { name: update("continue") });
  button.focus();
  act(() => useUpdateLocal.setState({ sending: true }));
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect((button as HTMLButtonElement).disabled).toBe(false);
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  expect(continueUpdate).not.toHaveBeenCalled();
  act(() => useUpdateLocal.setState({ sending: false }));
  fireEvent.click(button);
  expect(continueUpdate).toHaveBeenCalledTimes(1);
});
