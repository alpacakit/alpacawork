import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { startI18n, i18n } from "@alpacawork/i18n";
import { Reader } from "../src/features/reader/Reader";
import { DeskReaderTab } from "../src/features/inbox/DeskReaderTab";
import { useDraftStore } from "../src/features/forms/draft-store";
import { useDialogStore } from "../src/state/dialog-store";
import { useViewStore } from "../src/state/view-store";
import { useOpeningWait } from "../src/data/read-scheduler";
import { TestWorkspace, at, decideItem, dto, fieldList, questionFixture, screenData, taskFixture, tree, userBall } from "./fixtures";
import { useConnection } from "../src/data/connection";
import { queryClient } from "../src/data/query-client";
import { TaskActionSlot } from "../src/features/coordinator/task-action-slot";
import { TaskAbout } from "../src/features/reader/TaskAbout";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
beforeEach(() => {
  useViewStore.setState(useViewStore.getInitialState());
  useDialogStore.setState({ dialog: null });
  useDraftStore.setState({ entries: {}, unavailable: false });
  sessionStorage.clear();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const open = (profiles = tree().profiles) => {
  const data = screenData(tree({ tasks: [dto({ title: "Title" })], profiles }));
  act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "task" }));
  // The conversation's row over the input, where the reader draws its task actions.
  return render(<TestWorkspace data={data}><TaskActionSlot /><Reader mode="embedded" /></TestWorkspace>);
};

test("History keeps its reading surface on an unplaced task; person and placement tabs are absent", async () => {
  open();
  expect(screen.getByRole("heading", { name: "Title" })).toBeTruthy();
  await waitFor(() => expect(document.querySelector("[data-report-feed]")).toBeTruthy());
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.queryByRole("button", { name: "Assign agents" })).toBeNull();
});

test("while what is held of the task is being read again, its placeholder stands from the first frame", () => {
  onTestFinished(() => useOpeningWait.setState({ task: null, stale: false }));
  useOpeningWait.setState({ task: "T1", stale: true });
  open();
  const placeholder = document.querySelector('[data-skeleton="reports"]')!;
  expect(placeholder.classList.contains("animate-placeholder")).toBe(false);
  expect(document.querySelector("[data-report-feed]")).toBeNull();
});

test("a pending question opens the phone reader at full height even when the placement is blocked", async () => {
  const question = questionFixture({ id: "Q1", decide: [decideItem("Which time?", [["Morning"], ["Afternoon"]])] });
  const data = screenData(tree({
    tasks: [taskFixture({ state: "doing", ball: userBall("blocked", "no_profile:test", at, { code: "no_profile" }) })],
    questions: [question],
    userQuestions: { T1: [{ ...question, destination: { kind: "user" }, taskTitle: "Task one" }] },
  }));
  act(() => useViewStore.getState().openTask("T1", { reader: true }));
  const view = render(<TestWorkspace data={data}><Reader mode="sheet" /></TestWorkspace>);
  const grow = view.container.querySelector<HTMLButtonElement>("[data-reader-grow]")!;
  await waitFor(() => expect(grow.getAttribute("aria-label")).toBe("Return to sheet"));
  act(() => useViewStore.getState().setReaderSheet({ whole: false }));
  expect(grow.getAttribute("aria-label")).toBe("Open full screen");
});

test("History and Context with shipped fields open without fetching definitions or flashing English headings", async () => {
  await i18n.changeLanguage("ja");
  try {
    const data = screenData(tree({ tasks: [dto({ title: "Title", values: { notes: "Sample notes" } })] }));
    queryClient.removeQueries({ queryKey: ["fields", data.info.root], exact: true });
    const fetchElsewhere = globalThis.fetch;
    const readFields = vi.fn(() => Promise.resolve(Response.json(fieldList())));
    vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => String(url).includes("/api/commands/field/list")
      ? readFields() : fetchElsewhere(url, init));
    act(() => useViewStore.getState().openTask("T1", { reader: true, pane: "task" }));
    const view = render(<TestWorkspace data={{ ...data, seed: () => {} }}><Reader mode="embedded" /></TestWorkspace>);

    await waitFor(() => expect(document.querySelector("[data-report-feed]")).toBeTruthy());
    expect(readFields).not.toHaveBeenCalled();
    view.unmount();
    render(<TestWorkspace data={{ ...data, seed: () => {} }}><DeskReaderTab tab={{ kind: "context", owner: "T1" }} /></TestWorkspace>);
    await waitFor(() => expect(screen.getByRole("heading", { name: "本文" })).toBeTruthy());
    expect(screen.getByText("Sample notes")).toBeTruthy();
    expect(readFields).not.toHaveBeenCalled();
  } finally { await i18n.changeLanguage("en"); }
});

test("Context with a custom value waits for its definition without flashing English headings", async () => {
  await i18n.changeLanguage("ja");
  try {
    const data = screenData(tree({ tasks: [dto({ title: "Title" })] }));
    queryClient.removeQueries({ queryKey: ["fields", data.info.root], exact: true });
    const fetchElsewhere = globalThis.fetch;
    let resolve!: (response: Response) => void;
    const promise = new Promise<Response>(done => { resolve = done; });
    const readFields = vi.fn(() => promise);
    vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => String(url).includes("/api/commands/field/list")
      ? readFields() : fetchElsewhere(url, init));
    const fields = fieldList().fields;
    const custom = { ...fields.find(field => field.id === "notes")!, id: "example", title: "試作", default: false, stored: true };
    const task = { ...data.tasks[0]!, values: {
      fields: ["notes", custom.id], from: null, values: { notes: "Sample notes", [custom.id]: "Sample value" },
      context: "## Notes\nSample notes\n\n## 試作\nSample value",
    } };
    render(<TestWorkspace data={{ ...data, seed: () => {} }}><TaskAbout task={task} onFollow={() => {}} /></TestWorkspace>);
    await waitFor(() => expect(readFields).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("heading", { name: "Notes" })).toBeNull();
    resolve(Response.json({ fields: [...fields, custom] }));
    expect(await screen.findByRole("heading", { name: "本文" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "試作" })).toBeTruthy();
    expect(screen.getByText("Sample value")).toBeTruthy();
  } finally { await i18n.changeLanguage("en"); }
});

// Sending stays blocked while offline (forms.test: "offline blocks sending…"); opening the state form does not.
test("stopped updates write nothing in the full text: the bar's offline mark alone says it", () => {
  useConnection.setState({ state: "reconnecting", offline: true, failures: 1 });
  try {
    open();
    expect(screen.queryByText(/Updates have stopped/)).toBeNull();
  } finally { useConnection.setState({ state: "live", offline: false, failures: 0 }); }
});

test("a file opened from a descendant keeps the list row to return to", () => {
  const row = document.createElement("button");
  document.body.append(row);
  try {
    useViewStore.setState({ selected: "T1" });
    useViewStore.getState().openTask("T12", { reader: true, returnTo: row });
    expect(useViewStore.getState().reader.returnTo).toMatchObject({ element: row, selected: "T1" });
    useViewStore.getState().openTaskFile("T12", "report.md");
    expect(useViewStore.getState()).toMatchObject({ view: "T12/report.md", reader: { returnTo: { element: row, selected: "T1" } } });
    useViewStore.getState().closeReader();
    expect(useViewStore.getState().selected).toBe("T1");
  } finally { row.remove(); }
});
