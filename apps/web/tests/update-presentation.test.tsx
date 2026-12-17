import type { UpdatePhase, UpdateStatus } from "@alpacawork/contract";
import { expect, test } from "vitest";
import { presentUpdates } from "../src/features/update/update-presentation";

const candidate = { candidateId: "c1", version: "0.2.1", runs: 1, requiresNoRuns: true };
const managed = (phase: UpdatePhase, automatic = true, checkOverdue = false): UpdateStatus =>
  ({ kind: "managed", phase, automatic, checkOverdue, completion: null });

test("attention outranks switching, switching outranks reload, and reload outranks availability", () => {
  const available = managed({ ...candidate, kind: "available" }, false);
  const applying = managed({ kind: "applying", version: candidate.version });
  const failed = managed({ ...candidate, kind: "failed", category: "disk" });
  const busy = presentUpdates({ status: applying, reloadRequired: true }).mark;
  expect(busy?.kind).toBe("busy");
  expect(presentUpdates({ status: failed, reloadRequired: true, desktop: { mark: busy } }).mark?.kind).toBe("attention");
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
