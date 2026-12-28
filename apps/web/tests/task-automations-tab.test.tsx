import { afterEach, beforeAll, expect, test } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { automation, listOf, result, run, seedAutomations, seedLatest, seedResults } from "./automation-fixture";
import { dto, screenData, TestWorkspace, tree } from "./fixtures";
import { queryClient } from "../src/data/query-client";
import { chooseBesideScope } from "../src/features/inbox/beside-scope";
import { openInboxAutomationRun } from "../src/features/inbox/state";
import { useViewStore } from "../src/state/view-store";
import { AutomationsCardBody } from "../src/features/automations/AutomationsCard";
import { TaskAutomationsTab } from "../src/features/automations/TaskAutomationsTab";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => { cleanup(); queryClient.clear(); useViewStore.setState(useViewStore.getInitialState()); chooseBesideScope("automations", undefined); });

const at = (minute: number) => `2026-12-13T01:${String(minute).padStart(2, "0")}:00.000Z`;
const listed = (attribute: string) => [...document.querySelectorAll(`[${attribute}]`)].map(row => row.getAttribute(attribute));

test("the tab shows what the runs of every automation in view came to, or this task's alone", async () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedAutomations(data, listOf(["A1", "A2", "A4"].map(id => automation({ id, name: id }))));
  const own = [run(9, { automationId: "A1", at: at(9) }), run(2, { automationId: "A4", at: at(2), state: "failed" })];
  seedResults(data, { taskTree: "T1" }, own.map(one => result(one)));
  seedResults(data, {}, [run(1, { automationId: "A2", at: at(30) }), ...own].map(one => result(one)));
  render(<TestWorkspace data={data}><TaskAutomationsTab task="T1" /></TestWorkspace>);
  expect(listed("data-automation-run")).toEqual(["A2:1", "A1:9", "A4:2"]);
  fireEvent.click(screen.getByRole("button", { name: "Task" }));
  expect(listed("data-automation-run")).toEqual(["A1:9", "A4:2"]);
});

test("the card has one row an automation: what failed, what is at work, then what each last came to", () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  const ID: Record<string, string> = { never: "A1", quiet: "A2", found: "A3", working: "A4", off: "A5", failed: "A6", waiting: "A7", again: "A8" };
  seedAutomations(data, listOf([
    ...["never", "quiet", "found", "working", "waiting"].map(name => automation({ id: ID[name], name })), automation({ id: ID.off, name: "off", enabled: false, everEnabled: true, awaitingEnable: true }),
    automation({ id: ID.failed, name: "failed", enabled: false, disabledReason: "consecutive_failures", awaitingEnable: true,
      attention: [{ kind: "disabled", at: at(1), run: null, reasonKind: null, reasonText: null }] }),
    automation({ id: ID.again, name: "again", attention: [{ kind: "failed", at: at(2), run: 5, reasonKind: null, reasonText: "Synthetic failure" }] }),
  ]));
  const task = (state: "doing" | "done") => ({ id: `T-${state}`, title: `Work ${state}`, state });
  seedLatest(data, {}, [result(run(9, { automationId: ID.quiet, at: at(40), summary: "Nothing new" })), result(run(8, { automationId: ID.off, at: at(30), tasks: [task("done")] })),
    result(run(3, { automationId: ID.found, at: at(20), tasks: [task("done")] })), result(run(4, { automationId: ID.waiting, at: at(15), state: "waiting", summary: null })), result(run(2, { automationId: ID.working, at: at(10), tasks: [task("doing")] })),
    result(run(6, { automationId: ID.again, at: at(5), state: "running", summary: null })), result(run(1, { automationId: ID.failed, at: at(1), state: "failed", summary: null, reasonText: "Synthetic failure" }))]);
  render(<TestWorkspace data={data}><AutomationsCardBody task="T1" /></TestWorkspace>);
  const row = (name: string) => document.querySelector(`[data-automation-row="${ID[name]}"]`)!;
  const names = () => [...document.querySelectorAll("[data-automation-row]")].map(each => each.querySelector("[data-widget-row-title]")!.textContent);
  expect(names()).toEqual(["again", "failed", "working"]);
  fireEvent.click(screen.getByRole("button", { name: "5 more" }));
  expect(names()).toEqual(["again", "failed", "working", "found", "waiting", "off", "quiet", "never"]);
  expect([...row("off").querySelectorAll("[data-automation-mark]")].map(mark => mark.getAttribute("data-automation-mark"))).toEqual(["off"]);
  // Off is written pale; off after failures still asks for a look, so it is not.
  expect([...document.querySelectorAll("[data-off]")]).toEqual([row("off")]);
  expect(row("failed").textContent).toContain("Off after failures");
  expect(row("failed").querySelector("[data-automation-mark]")).toBeNull();
  // One at work again after a failure says both, and why it failed.
  expect([...row("again").querySelectorAll("[data-result-state]")].map(state => state.textContent)).toEqual(["Failed", "In progress"]);
  expect(row("again").textContent).toContain("Synthetic failure");
  expect(row("found").textContent).toContain("Work done");
  expect(row("quiet").textContent).toContain("Nothing new");
  // Any view of an automation keeps its row marked.
  act(() => { useViewStore.setState({ selected: "T1" }); openInboxAutomationRun("T1", ID.found!, { pane: "log", run: 3 }); });
  expect([...document.querySelectorAll("[data-automation-row] [aria-current]")].map(each => each.closest("li"))).toEqual([row("found")]);
});
