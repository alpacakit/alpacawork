/**
 * The phone's reader is one sheet over the list. What opens from it, and going back, changes what it shows and how tall
 * it stands, each step as tall as it was left; the sheet itself and the list under it stay.
 */
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { queryClient } from "../src/data/query-client";
import { openAutomation } from "../src/features/automations/open";
import { Workbench } from "../src/features/shell/Workbench";
import { openScreenLink } from "../src/state/bootstrap";
import { closeReaderStep, readerReturns } from "../src/state/history-step";
import { useViewStore } from "../src/state/view-store";
import { automation, listOf, seedAutomations } from "./automation-fixture";
import { at, decideItem, dto, homeFixture, narrowScreen, questionFixture, screenData, taskFixture, TestWorkspace, tree, userBall } from "./fixtures";
import { fakeNavigation, sessionHistory } from "./navigation-fake";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
beforeEach(() => { history.replaceState(null, "", "/"); useViewStore.setState(useViewStore.getInitialState()); });
afterEach(() => { cleanup(); queryClient.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const stand = (narrow: boolean) => {
  onTestFinished(narrowScreen(narrow).restore);
  sessionHistory(); fakeNavigation();
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  const question = questionFixture({ id: "Q1", taskId: "T3", decide: [decideItem("Which time?", [["Morning"], ["Afternoon"]])] });
  const data = screenData(tree({
    tasks: [dto({ id: "T1", state: "todo" }), dto({ id: "T2", state: "todo" }), taskFixture({ id: "T3", state: "waiting", ball: userBall("question", "Q1", at, { questionId: "Q1" }) })],
    home: homeFixture([{ taskId: "T1", section: "awaited" }]),
    questions: [question],
    userQuestions: { T3: [{ ...question, destination: { kind: "user" }, taskTitle: "Task three" }] },
  }));
  seedAutomations(data, listOf([automation({ id: "A1" })]));
  render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
};
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const go = async (move: () => void) => { act(move); await settle(); };
const open = (id: string) => go(() => useViewStore.getState().openTask(id, { reader: true }));
const resize = (whole: boolean) => go(() => useViewStore.getState().setReaderWhole(whole));
const back = () => go(() => history.back()), forward = () => go(() => history.forward());
const shown = () => { const { automation, selected, reader } = useViewStore.getState(); return [automation?.id ?? (reader.open ? selected : null), !!reader.whole]; };
const sheet = () => {
  const sheets = document.querySelectorAll("[data-task-sheet]");
  expect(sheets).toHaveLength(1);
  return sheets[0]!;
};

test("an automation, a task opened from it, and back: one sheet throughout, each as tall as it was left", async () => {
  stand(true);
  await go(() => openAutomation("A1"));
  const first = sheet();
  expect(shown()).toEqual(["A1", false]);
  await resize(true);
  // What opens from a sheet stands as tall as the sheet does.
  await open("T1");
  expect([shown(), sheet()]).toEqual([["T1", true], first]);
  await resize(false);
  expect(readerReturns()).toBe(true);
  await go(closeReaderStep);
  expect([shown(), sheet()]).toEqual([["A1", true], first]);
  expect(readerReturns()).toBe(false);
  await forward();
  expect([shown(), sheet()]).toEqual([["T1", false], first]);
  await back();
  expect([shown(), sheet()]).toEqual([["A1", true], first]);
  await go(closeReaderStep);
  expect(document.querySelector("[data-task-sheet]")).toBeNull();
});

test("a sheet left low is low again after Back from one pulled whole, and Forward finds that one whole", async () => {
  stand(true);
  await open("T1");
  await open("T2");
  await resize(true);
  await back();
  expect(shown()).toEqual(["T1", false]);
  await forward();
  expect(shown()).toEqual(["T2", true]);
});

test("a question opens its sheet whole, and one let down is left low by Back", async () => {
  stand(true);
  await open("T3");
  await waitFor(() => expect(shown()).toEqual(["T3", true]));
  await resize(false);
  await open("T1");
  await back();
  expect(shown()).toEqual(["T3", false]);
});

test.each([["with no sheet up", false], ["from a low sheet", true]])("a question a link leads to opens its sheet whole too, %s", async (_, up) => {
  stand(true);
  if (up) await open("T1");
  await go(() => openScreenLink("/?task=T3"));
  await waitFor(() => expect(shown()).toEqual(["T3", true]));
});

test("a link to where the sheet stands already, made whole by it, takes no step", async () => {
  stand(true);
  await open("T1");
  const steps = history.length;
  await go(() => openScreenLink(location.href, { whole: true }));
  expect([shown(), history.length]).toEqual([["T1", true], steps]);
});

test.each([
  ["on a phone what opens from the sheet leaves the list under it", true, "inbox"],
  ["on a wide screen the list beside the reader follows what is opened", false, "other"],
] as const)("%s", async (_, narrow, list) => {
  stand(narrow);
  await go(() => openAutomation("A1"));
  await open("T1");
  expect(useViewStore.getState().list).toBe(list);
});

test("on a phone a task opened with no sheet up is shown in the list that has it", async () => {
  stand(true);
  await open("T1");
  expect(useViewStore.getState().list).toBe("other");
});
