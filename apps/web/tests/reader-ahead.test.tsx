import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "../src/data/query-client";
import { startReadScheduler } from "../src/data/read-scheduler";
import { useConnection } from "../src/data/connection";
import { useReaderReads } from "../src/features/reader/NextQuestion";
import { useViewStore } from "../src/state/view-store";
import { dto, screenData, TestWorkspace, tree } from "./fixtures";

afterEach(() => { cleanup(); queryClient.clear(); vi.restoreAllMocks(); });

test("under a pointer that stays, the button's next Task is read ahead as soon as it names another", async () => {
  const data = screenData(tree({ tasks: ["T1", "T2", "T3"].map((id) => dto({ id })) }));
  useConnection.setState({ state: "live", offline: false, fresh: true });
  useViewStore.setState((state) => ({ selected: "T1", reader: { ...state.reader, open: true, pane: "task" } }));
  onTestFinished(startReadScheduler(queryClient));
  const asked: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((url) => { asked.push(String(url)); return new Promise(() => {}); });
  const Next = ({ id }: { id: string }) => { useReaderReads(); return <button data-opens-task={id}>next</button>; };
  const ui = (id: string) => <QueryClientProvider client={queryClient}><TestWorkspace data={data}><Next id={id} /></TestWorkspace></QueryClientProvider>;
  const { rerender } = render(ui("T2"));
  queryClient.removeQueries({ predicate: (query) => ["task", "task-files", "task-history"].includes(String(query.queryKey[0])) });
  const views = (id: string) => asked.filter((url) => url.includes("/task/view") && url.endsWith(`task=${id}`)).length;

  fireEvent.pointerOver(screen.getByText("next"), { pointerType: "mouse" });
  await vi.waitFor(() => expect(views("T2")).toBe(1));
  rerender(ui("T3"));
  await vi.waitFor(() => expect(views("T3")).toBe(1));
});

test("a finger reads ahead on a button that names a Task, not on a row it may be scrolling", async () => {
  const data = screenData(tree({ tasks: ["T1", "T2", "T3"].map((id) => dto({ id })) }));
  useConnection.setState({ state: "live", offline: false, fresh: true });
  useViewStore.setState((state) => ({ selected: "T1", reader: { ...state.reader, open: true, pane: "task" } }));
  onTestFinished(startReadScheduler(queryClient));
  const asked: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((url) => { asked.push(String(url)); return new Promise(() => {}); });
  const Controls = () => { useReaderReads(); return <ul><li data-row="T3">row</li><li><button data-opens-task="T2">next</button></li></ul>; };
  render(<QueryClientProvider client={queryClient}><TestWorkspace data={data}><Controls /></TestWorkspace></QueryClientProvider>);
  queryClient.removeQueries({ predicate: (query) => ["task", "task-files", "task-history"].includes(String(query.queryKey[0])) });
  const views = (id: string) => asked.filter((url) => url.includes("/task/view") && url.endsWith(`task=${id}`)).length;

  fireEvent.pointerDown(screen.getByText("row"), { pointerType: "touch" });
  fireEvent.pointerDown(screen.getByText("next"), { pointerType: "touch" });
  await vi.waitFor(() => expect(views("T2")).toBe(1));
  expect(views("T3")).toBe(0);
});
