import type { UpdatePhase, UpdateStatus } from "@alpacawork/contract";
import type { DesktopUpdatePhase, DesktopUpdateState } from "@alpacawork/contract/desktop-workspace";
import { expect, test } from "vitest";
import { presentDesktopUpdate, presentUpdates } from "../src/features/update/update-presentation";

const candidate = { candidateId: "c1", version: "0.2.1", runs: 1, requiresNoRuns: true };
const managed = (phase: UpdatePhase, automatic = true, checkOverdue = false): UpdateStatus =>
  ({ kind: "managed", phase, automatic, checkOverdue, checkedAt: null, completion: null });

test("attention and switching outrank reload, which outranks availability", () => {
  const available = managed({ ...candidate, kind: "available" }, false);
  const applying = managed({ kind: "applying", version: candidate.version });
  const failed = managed({ ...candidate, kind: "failed", category: "disk" });
  const busy = presentUpdates({ status: applying, reloadRequired: true }).mark;
  expect(busy?.kind).toBe("busy");
  expect(presentUpdates({ status: failed, reloadRequired: true }).mark?.kind).toBe("attention");
  expect(presentUpdates({ status: available, reloadRequired: true }).mark?.kind).toBe("reload");
  expect(presentUpdates({ status: available, reloadRequired: false }).mark?.kind).toBe("available");
  expect(presentUpdates({ status: { kind: "unmanaged" }, reloadRequired: false }).mark).toBeNull();
});

test("automatic preparation, ordinary waiting and a prolonged check failure leave the gear clear", () => {
  const automaticReady = { ...candidate, kind: "ready" as const, overdue: false };
  const mark = (phase: UpdatePhase) => presentUpdates({ status: managed(phase, true, true), reloadRequired: false }).mark;
  expect(mark({ kind: "preparing", version: candidate.version })).toBeNull();
  expect(mark({ ...candidate, kind: "available" })).toBeNull();
  expect(mark({ kind: "current" })).toBeNull();
  expect(mark(automaticReady)).toBeNull();
  expect(mark({ ...automaticReady, overdue: true, requiresNoRuns: false })).toBeNull();
  expect(mark({ ...automaticReady, overdue: true })?.kind).toBe("available");
});

const desktop = (phase: DesktopUpdatePhase, options: Partial<Omit<DesktopUpdateState, "phase">> = {}): DesktopUpdateState =>
  ({ version: "0.2.0", automatic: true, supportsAutoInstall: true, checkOverdue: false, phase, ...options });
const downloaded = { kind: "ready", version: "0.2.1", overdue: false, manualDownloadUrl: null } as const;

test("only desktop updates needing action or overdue for restart mark the gear", () => {
  expect(presentDesktopUpdate(desktop(downloaded))).toMatchObject({ mark: null, card: { wait: "idle" } });
  expect(presentDesktopUpdate(desktop({ kind: "checking" }))).toMatchObject({ mark: null, card: { kind: "checking" } });
  expect(presentDesktopUpdate(desktop({ kind: "downloading", version: "0.2.1" }))).toMatchObject({ mark: null, card: { kind: "downloading" } });
  expect(presentDesktopUpdate(desktop({ ...downloaded, overdue: true }))).toMatchObject({ mark: { kind: "available" }, card: { wait: "overdue" } });
  expect(presentDesktopUpdate(desktop(downloaded, { automatic: false }))).toMatchObject({ mark: { kind: "available" }, card: { wait: "manual" } });
  const linux = desktop({ ...downloaded, manualDownloadUrl: "https://example.invalid/release" }, { supportsAutoInstall: false });
  expect(presentDesktopUpdate(linux)).toMatchObject({ mark: { kind: "available" }, card: { wait: "download" } });
});

test("a desktop network failure stays quiet while an overdue check is offered in the card", () => {
  const phase = { kind: "failed", code: "network", version: null } as const;
  expect(presentDesktopUpdate(desktop(phase))).toEqual({ mark: null, card: { kind: "current", checkOverdue: false } });
  expect(presentDesktopUpdate(desktop(phase, { checkOverdue: true }))).toEqual({ mark: null, card: { kind: "current", checkOverdue: true } });
});

test("the shared gear shows the highest-priority mark without changing the server card", () => {
  const available = managed({ ...candidate, kind: "available" }, false);
  const applying = managed({ kind: "applying", version: candidate.version });
  const failed = desktop({ kind: "failed", code: "not-in-applications", version: null });
  const overdue = desktop({ ...downloaded, overdue: true });
  expect(presentUpdates({ status: applying, reloadRequired: true, desktop: failed }))
    .toMatchObject({ mark: { kind: "attention", label: "failed" }, card: { kind: "applying" } });
  expect(presentUpdates({ status: applying, reloadRequired: true, desktop: overdue }).mark?.kind).toBe("busy");
  expect(presentUpdates({ status: available, reloadRequired: true, desktop: overdue }).mark?.kind).toBe("reload");
  expect(presentUpdates({ status: undefined, reloadRequired: false, desktop: overdue }).mark?.kind).toBe("available");
});
