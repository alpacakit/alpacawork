import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { startI18n } from "@alpacawork/i18n";
import type { TaskHistoryDTO } from "@alpacawork/contract/control";
import { ReportFeed } from "../src/features/reader/ReportFeed";
import { resources } from "../src/data/resources";
import { queryClient } from "../src/data/query-client";
import { dto, indexOf, screenData, TestWorkspace, tree } from "./fixtures";

beforeAll(() => startI18n());
afterEach(() => { cleanup(); queryClient.clear(); vi.restoreAllMocks(); });
test("the real report consumer uses the window's order for same-time mixed kinds and IDs, and for a late record", async () => {
  const at = "2026-10-20T11:39:51.452Z";
  const records: TaskHistoryDTO["events"] = [
    { id: "aB", kind: "request", taskId: "T1", fromChild: false, at, state: null, by: "main", title: "Do this", summary: "Full instruction" },
    { id: "Z", kind: "comment", taskId: "T1", fromChild: false, at, state: null, by: "human", title: "Keep comment", summary: "" },
    { id: "a_", kind: "answer", taskId: "T1", fromChild: false, at, state: null, by: "human", title: "Keep answer", summary: "" },
    { id: "Ab", kind: "comment", taskId: "T1", fromChild: false, at, state: null, by: "human", title: "Mixed case", summary: "" },
    { id: "aA", kind: "question", taskId: "T2", fromChild: true, at, state: null, by: null, title: "Child question", summary: "", open: true },
  ];
  const value = tree({ tasks: [dto(), dto({ id: "T2", parentId: "T1" })] });
  const data = screenData(value), index = indexOf(value);
  const key = resources.history(index.root, "T1").queryKey;
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  const rows = () => [...document.querySelectorAll("[data-report-key]")].map(row => row.getAttribute("data-report-key"));
  const window = { events: records, nextBefore: null, live: null };
  act(() => queryClient.setQueryData(key, { pages: [window], pageParams: [null] }));
  await waitFor(() => expect(rows()).toEqual(["log:T2:aA", "log:T1:a_", "request:aB", "log:T1:Z", "log:T1:Ab"]));
  const late = { ...records[1]!, id: "aZ", title: "Late supplement" };
  act(() => queryClient.setQueryData(key, { pages: [{ ...window, events: [late, ...records] }], pageParams: [null] }));
  await waitFor(() => expect(rows()).toEqual(["log:T2:aA", "log:T1:a_", "log:T1:aZ", "request:aB", "log:T1:Z", "log:T1:Ab"]));
});
