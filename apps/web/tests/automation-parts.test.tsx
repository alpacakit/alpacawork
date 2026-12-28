import { startI18n } from "@alpacawork/i18n";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { automationAddress } from "@/domain/viewer-target";
import { deskModel } from "@/features/inbox/desk-tabs";
import { openAutomationBeside } from "@/features/inbox/state";
import { tabAddress, tabFromView } from "@/features/inbox/tab-kinds";
import { Workbench } from "@/features/shell/Workbench";
import { queryClient } from "@/data/query-client";
import { overviewLayout, showCard } from "@/features/inbox/overview-layout";
import { useViewStore } from "@/state/view-store";
import { automation, listOf, seedAutomations, seedOne } from "./automation-fixture";
import { dto, screenData, TestWorkspace, tree } from "./fixtures";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  queryClient.clear();
  overviewLayout.remove();
  const { store } = deskModel("T1");
  store.setState(store.getInitialState(), true);
  useViewStore.setState(useViewStore.getInitialState());
  history.replaceState(null, "", "/");
});

test("a part of an automation is a tab of its own only on a task's desk, and its address leads back to it", () => {
  const about = automationAddress("A1", { pane: "about" });
  const [desk, ...others] = (["desk", "phone", "analysis", "beside"] as const).map(place => tabFromView("T1", "task", about, undefined, place)!);
  expect(desk).toMatchObject({ kind: "automation-part", pane: "about", id: "automation:A1:about" });
  expect(tabAddress("T1", desk!).view).toBe(about);
  for (const tab of others) expect(tab).toMatchObject({ kind: "automation", pane: "about", id: "automation:A1" });
  expect(tabFromView("T1", "task", automationAddress("A1", { run: 3 }))).toMatchObject({ kind: "automation", run: 3 });
});

/** A task's desk with room for both columns: jsdom draws nothing, and no room is one column. */
async function deskWith(one: ReturnType<typeof automation>, projects: Parameters<typeof dto>[0][] = []) {
  startI18n();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.matches("main") ? new DOMRect(0, 0, 1440, 900) : new DOMRect();
  });
  const data = screenData(tree({ tasks: [dto({ id: "T1", title: "Review work" }), ...projects.map(dto)] }));
  seedAutomations(data, listOf([one]));
  seedOne(data, one);
  history.replaceState(null, "", "/?task=T1&reader=1&agent=1");
  render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  await waitFor(() => expect(useViewStore.getState().selected).toBe("T1"));
  act(() => openAutomationBeside(one.id));
  await waitFor(() => expect(find(`[data-automation-window="${one.id}"] [data-automation-toggle]`)).toBeTruthy());
}
const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const placeOf = (id: string) => deskModel("T1").store.getState().tasks.T1!.open.find(tab => tab.id === id)?.at;

test("the Overview is of the side of the desk pressed last", async () => {
  await deskWith(automation({ id: "A2", name: "Morning" }));
  const overview = () => find('[data-automation-overview="A2"]');
  expect(overview()).toBeTruthy();
  fireEvent.pointerDown(find('[data-desk-tab="history"]')!);
  expect(overview()).toBeNull();
  // The Overview itself, and what is outside the desk, change nothing.
  fireEvent.pointerDown(find("[data-inbox-right-panel]")!);
  expect(overview()).toBeNull();
  fireEvent.pointerDown(find('[data-automation-window="A2"]')!);
  expect(overview()).toBeTruthy();
  // Asking again for the one already in view, as from the list, looks at it once more.
  fireEvent.pointerDown(find('[data-desk-tab="history"]')!);
  act(() => openAutomationBeside("A2"));
  expect(overview()).toBeTruthy();
});

test("a draft's switch over its results leads to what turning it on waits for, in the settings' own tab in the same place", async () => {
  await deskWith(automation({ id: "A9", name: "Draft", enabled: false, everEnabled: false, needsBeforeEnable: true }));
  fireEvent.click(find("[data-automation-toggle]")!);
  await waitFor(() => expect(find('[data-automation-band="before-on"]')?.dataset.asked).toBe(""));
  expect(placeOf("automation:A9:about")).toBe("right.top");
  expect(placeOf("automation:A9")).toBe("right.top");
});

test("opened with the keyboard from the Overview's panel, a part's tab takes the focus", async () => {
  await deskWith(automation({ id: "A2", name: "Morning" }));
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList);
  const strip = find('[data-inbox-strip-card="automation-files"]')!;
  strip.focus();
  fireEvent.click(strip);
  const card = '[data-inbox-right-panel] [data-widget-open="automation-files"]';
  await waitFor(() => expect(document.activeElement?.closest("[data-inbox-widget]")).toBe(find('[data-inbox-widget="automation-files"]')));
  find(card)!.focus();
  fireEvent.click(find(card)!);
  await waitFor(() => expect(document.activeElement?.closest<HTMLElement>("[data-desk-tab]")?.dataset.deskTab).toBe("automation:A2:files"));
});

test("a part's tab says whose it is and how it stands, and leads back to the run left open in the results", async () => {
  await deskWith(automation({ id: "A2", name: "Morning" }));
  act(() => openAutomationBeside("A2", { view: { pane: "log", run: 3 } }));
  act(() => openAutomationBeside("A2", { view: { pane: "code" } }));
  await waitFor(() => expect(find('[data-desk-tab="automation:A2:code"]')?.textContent).toContain("A2"));
  await waitFor(() => expect(find('[data-automation-window="A2"] [data-head-title] [data-automation-toggle]')).toBeTruthy());
  fireEvent.click(find("[data-detail-back]")!);
  await waitFor(() => expect(useViewStore.getState().view).toBe(automationAddress("A2", { run: 3 })));
});

test("with no AI to run it, the switch pressed over the settings leads to what sets one up", async () => {
  await deskWith(automation({ id: "A5", name: "Rules", enabled: false, everEnabled: false, live: null, builtin: "extract-rules", disabledReason: "ai_unavailable" }));
  act(() => openAutomationBeside("A5", { view: { pane: "about" } }));
  const band = () => find('[data-automation-band="ai-off"]');
  await waitFor(() => expect(band()).toBeTruthy());
  expect(band()!.dataset.asked).toBeUndefined();
  fireEvent.click(find("[data-automation-toggle]")!);
  await waitFor(() => expect(document.activeElement).toBe(band()!.querySelector("[data-automation-band-act]")));
  expect(band()!.dataset.asked).toBe("");
});

test("the Overview names an automation's newest files, from every project it keeps them in, and one pressed opens", async () => {
  const file = (name: string, day: number) => ({ name, at: `2026-11-0${day}T00:00:00.000Z`, size: 10, revision: "r" });
  await deskWith(automation({ id: "A2", name: "Morning", folderProjects: ["P1", "P2"] }), [
    { id: "P1", kind: "project", files: [file("plan.md", 9), file("automations/A2/old.md", 1), file("automations/A2/days/0104.md", 4)] },
    { id: "P2", kind: "project", files: [file("automations/A2/sums.csv", 5), file("automations/A2/memo.md", 2), file("automations/A20/other.md", 8)] },
  ]);
  const rows = () => [...document.querySelectorAll<HTMLElement>('[data-inbox-widget="automation-files"] [data-summary-line]')];
  expect(rows().map((row) => row.querySelector("[data-widget-row-title]")!.textContent)).toEqual(["sums.csv", "days/0104.md", "memo.md"]);
  fireEvent.click(rows()[1]!);
  await waitFor(() => expect(rows()[1]!.getAttribute("aria-current")).toBe("true"));
  expect(find('[data-desk-tab*="days/0104.md"]')).toBeTruthy();
});

test("a card taken out of an automation's Overview leaves the folded strip as well, and stays offered", async () => {
  await deskWith(automation({ id: "A2", name: "Morning" }));
  act(() => overviewLayout.set(showCard(overviewLayout.get(), "automation-code", false)));
  expect(find('[data-inbox-widget="automation-code"]')).toBeNull();
  expect(find('[data-inbox-strip-card="automation-code"]')).toBeNull();
  fireEvent.click(find("[data-overview-choose]")!);
  fireEvent.click(find('[data-overview-choice="automation-code"]')!);
  expect(find('[data-inbox-widget="automation-code"]')).toBeTruthy();
});
