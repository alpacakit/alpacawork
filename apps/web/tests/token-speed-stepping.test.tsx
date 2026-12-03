import { describe, expect, it } from "vitest";
import type { Task } from "@/data/types";
import type { WorkspaceData } from "@/data/workspace-store";
import { rowShown } from "@/features/tree/token-speed";

const NOW = 1_000_000;
const step = (state: "running" | "done") => ({ id: "s", at: "2026-12-03T06:00:00Z", tool: "Bash", kind: "command", text: "sleep 600", more: 0, about: null, state, result: null });
const row = { id: "T1", homeRow: { section: "doing" }, rowFacts: { runningRuns: 1 }, runsBelow: [] } as unknown as Task;
const workspace = (lastOutput: number, steps: ReturnType<typeof step>[], lastActivityAt = lastOutput) => {
  const run = { id: "R1", taskId: "T1", agent: "claude", state: "running",
    activity: { steps, output: { buckets: [[lastOutput, 40]], lastActivityAt } } };
  return { people: { runs: new Map([["R1", run]]), runsByTask: new Map([["T1", [run]]]) } } as unknown as WorkspaceData;
};

describe("rowShown", () => {
  it("marks a silent row while a step runs or moved within the minute, and leaves a bare 0 to a minute of no movement", () => {
    expect(rowShown(row, workspace(NOW - 120, [step("running")]), NOW)).toMatchObject({ rate: 0, stepping: true });
    // A long command ended 10 seconds ago: the next reply is being written and is counted only when it ends.
    expect(rowShown(row, workspace(NOW - 120, [step("done")], NOW - 10), NOW)).toMatchObject({ rate: 0, stepping: true });
    expect(rowShown(row, workspace(NOW - 120, [step("done")]), NOW)).toMatchObject({ rate: 0, stepping: false });
    expect(rowShown(row, workspace(NOW - 10, [step("running")]), NOW)).toMatchObject({ rate: 40, stepping: false });
  });
});
