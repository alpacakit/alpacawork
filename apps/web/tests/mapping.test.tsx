import { test, expect } from "vitest";
import { mapWorkspace } from "../src/data/map";
import type { ControlTreeDTO } from "@alpacawork/contract/control";
import { dto, tree, baselines, indexOf, logEntry, PROJECT_TASK } from "./fixtures";

const project = (value: ControlTreeDTO = tree(), baseline = baselines()) => mapWorkspace(indexOf(value), baseline);

test("index mapping preserves hash, parent, path and the state log, uses the last log time and shelves archived and deleted tasks", () => {
  const task = dto({ id: "T12", parentId: "T1", path: "tasks/T12", log: [...dto().log, logEntry({ id: "L2", kind: "reported", at: "2026-09-25T09:00:00Z", title: "New" })] });
  const mapped = project(tree({ tasks: [dto(), task] })).tasks[1]!;
  expect(mapped).toMatchObject({ id: "T12", parent: "T1", path: "tasks/T12", hash: task.hash, version: task.version, updatedAt: task.log.at(-1)!.at });
  expect(mapped.stateLog.map((log) => log.id)).toEqual(["L2"]);
  expect(mapped.stateLog[0]?.title).toBe("New");
  expect(mapped).not.toHaveProperty("body");
  expect(mapped).not.toHaveProperty("session");
  expect(project(tree({ tasks: [dto({ log: [] })] })).tasks[0]).toMatchObject({ updatedAt: "" });
  const shelved = project(tree({ tasks: [dto(), dto({ id: "T2", lifecycle: "archived" }), dto({ id: "T3", lifecycle: "deleted" })] }));
  expect(shelved.tasks.map((item) => item.id)).toEqual(["T1", PROJECT_TASK]);
  expect(shelved.shelved.map((item) => [item.task.id, item.lifecycle])).toEqual([["T2", "archived"], ["T3", "deleted"]]);
});

test("unchanged index rows keep their screen Task identity across a one-row delta", () => {
  const index = indexOf(tree({ tasks: [dto(), dto({ id: "T2" })] }));
  const baseline = baselines();
  const first = mapWorkspace(index, baseline);
  const next = mapWorkspace({ ...index, tasks: [index.tasks[0]!, { ...index.tasks[1]!, title: "Changed" }] }, baseline);
  expect(next.tasks[0]).toBe(first.tasks[0]);
  expect(next.tasks[1]).not.toBe(first.tasks[1]);
  // What the reader has seen changes the read marks only: a redraw of every row would follow a new row object.
  const unread = mapWorkspace(index, baselines([]));
  expect(unread.tasks[0]).toBe(first.tasks[0]);
  expect([first.readIds.has("T1"), unread.readIds.has("T1")]).toEqual([true, false]);
});
