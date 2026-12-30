import { afterEach, beforeAll, expect, test } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { automation, listOf, result, run, seedAutomations, seedLatest, seedResults } from "./automation-fixture";
import { dto, screenData, taskFixture, TestWorkspace, tree, userBall } from "./fixtures";
import { queryClient } from "../src/data/query-client";
import { chooseBesideScope, chosenScopes } from "../src/features/inbox/beside-scope";
import { openInboxAutomationRun } from "../src/features/inbox/state";
import { useViewStore } from "../src/state/view-store";
import { AutomationsCardBody } from "../src/features/automations/AutomationsCard";
import { TaskAutomationsTab } from "../src/features/automations/TaskAutomationsTab";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
afterEach(() => { cleanup(); queryClient.clear(); useViewStore.setState(useViewStore.getInitialState()); chosenScopes.remove(); });

const at = (minute: number) => `2026-12-13T01:${String(minute).padStart(2, "0")}:00.000Z`;
const listed = (attribute: string) => [...document.querySelectorAll(`[${attribute}]`)].map(row => row.getAttribute(attribute));

test("the tab shows what the runs of every automation in view came to, or this task's alone", async () => {
  const data = screenData(tree({ tasks: [dto({ id: "T1" })] }));
  seedAutomations(data, listOf(["A1", "A2", "A4"].map(id => automation({ id, name: id }))));
  const own = [run(9, { automationId: "A1", at: at(9) }), run(2, { automationId: "A4", at: at(2), state: "failed" })];
  seedResults(data, { taskTree: "T1" }, own.map(one => result(one)));
  seedResults(data, {}, [run(1, { automationId: "A2", at: at(30) }), ...own].map(one => result(one)));
  render(<TestWorkspace data={data}><TaskAutomationsTab task="T1" /></TestWorkspace>);
  expect(listed("data-automation-run")).toEqual(["A1:9", "A4:2"]);
  fireEvent.click(document.querySelector('[data-seg="all"]')!);
  expect(listed("data-automation-run")).toEqual(["A2:1", "A1:9", "A4:2"]);
});

test("the card tells what came of the automations: failures, then what asks for the person, then the latest", () => {
  const data = screenData(tree({ tasks: [taskFixture({ id: "T1" }), taskFixture({ id: "T3", title: "Work broken", state: "error" }), taskFixture({ id: "T2", title: "Work asking", state: "waiting", ball: userBall("review", "K1", at(3)) })] }));
  const ID = { never: "A1", quiet: "A2", found: "A3", working: "A4", off: "A5", failed: "A6", waiting: "A7", again: "A8", asking: "A9", first: "A10", broken: "A11", back: "A12" };
  seedAutomations(data, listOf([
    ...(["never", "quiet", "found", "working", "waiting", "asking", "first", "broken", "back"] as const).map(name => automation({ id: ID[name], name })), automation({ id: ID.off, name: "off", enabled: false, everEnabled: true, awaitingEnable: true }),
    automation({ id: ID.failed, name: "failed", enabled: false, disabledReason: "consecutive_failures", awaitingEnable: true,
      attention: [{ kind: "disabled", at: at(1), run: null, reasonKind: null, reasonText: null }] }),
    automation({ id: ID.again, name: "again", attention: [{ kind: "failed", at: at(2), run: 5, reasonKind: null, reasonText: "Synthetic failure" }] }),
  ]));
  const task = (state: "doing" | "done") => ({ id: `T-${state}`, title: `Work ${state}`, state });
  const cameOf = (name: keyof typeof ID, minute: number, extra: Parameters<typeof run>[1]) => result(run(1, { automationId: ID[name], at: at(minute), ...extra }));
  seedLatest(data, {}, [cameOf("quiet", 40, { summary: "Nothing new" }), cameOf("off", 30, { tasks: [task("done")] }),
    { ...cameOf("found", 20, { summary: "Three found", notify: true }), running: true },
    cameOf("waiting", 15, { state: "waiting", summary: null }), { ...cameOf("first", 14, { state: "running", summary: null }), running: true },
    // Turned on again since it failed: its attention is gone, so it is no failure here either.
    cameOf("back", 12, { state: "failed", summary: null, reasonText: "Fixed since" }),
    cameOf("working", 10, { tasks: [task("doing")] }), { ...cameOf("again", 5, { state: "failed", summary: null, reasonText: "Synthetic failure" }), running: true },
    cameOf("asking", 3, { tasks: [{ id: "T2", title: "Work asking", state: "waiting" }] }), cameOf("broken", 2, { tasks: [{ id: "T3", title: "Work broken", state: "error" }] })]);
  chooseBesideScope("automations", "all");
  render(<TestWorkspace data={data}><AutomationsCardBody task="T1" /></TestWorkspace>);
  const row = (name: keyof typeof ID) => document.querySelector(`[data-automation-row="${ID[name]}"]`)!;
  const names = () => [...document.querySelectorAll("[data-automation-row] [data-automation-name]")].map(each => each.textContent);
  const title = (name: keyof typeof ID) => row(name).querySelector("[data-widget-row-title]")!.textContent;
  const states = (name: keyof typeof ID) => [...row(name).querySelectorAll("[data-result-state]")].map(state => state.textContent);
  expect(names()).toEqual(["again", "broken", "failed"]);
  fireEvent.click(screen.getByRole("button", { name: "5 more" }));
  expect(names()).toEqual(["again", "broken", "failed", "asking", "off", "found", "back", "working"]);
  // Off is written pale; off after failures still asks for a look, so it is not.
  expect([...document.querySelectorAll("[data-off]")]).toEqual([row("off")]);
  expect(states("failed")).toEqual(["Off after failures"]);
  // A run under way leaves what came before it as the headline.
  expect([title("again"), states("again")]).toEqual(["Synthetic failure", ["Failed", "In progress"]]);
  expect([title("found"), states("found")]).toEqual(["Three found", ["In progress"]]);
  expect([title("working"), states("working")]).toEqual(["Work doing", ["In progress"]]);
  // Any view of an automation keeps its row marked.
  act(() => { useViewStore.setState({ selected: "T1" }); openInboxAutomationRun("T1", ID.found, { pane: "log", run: 3 }); });
  expect([...document.querySelectorAll("[data-automation-row] [aria-current]")].map(each => each.closest("li"))).toEqual([row("found")]);
});
