import { startI18n } from "@alpacawork/i18n";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { automationAddress } from "@/domain/viewer-target";
import { closeDeskTabById, deskModel } from "@/features/inbox/desk-tabs";
import { openAutomationBeside, openAutomations } from "@/features/inbox/state";
import { Workbench } from "@/features/shell/Workbench";
import { queryClient } from "@/data/query-client";
import { useViewStore } from "@/state/view-store";
import { automation, listOf, seedAutomations, seedOne } from "./automation-fixture";
import { dto, narrowScreen, screenData, TestWorkspace, tree } from "./fixtures";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  queryClient.clear();
  const { store } = deskModel("T1");
  store.setState(store.getInitialState(), true);
  useViewStore.setState(useViewStore.getInitialState());
  history.replaceState(null, "", "/");
});

/** A task's desk with room for both columns: jsdom draws nothing, and no room is one column. */
async function deskWith(one: ReturnType<typeof automation>) {
  startI18n();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.matches("main") ? new DOMRect(0, 0, 1440, 900) : new DOMRect();
  });
  const data = screenData(tree({ tasks: [dto({ id: "T1", title: "Review work" })] }));
  seedAutomations(data, listOf([one]));
  seedOne(data, one);
  history.replaceState(null, "", "/?task=T1&reader=1&agent=1");
  render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  await waitFor(() => expect(useViewStore.getState().selected).toBe("T1"));
  act(() => openAutomationBeside(one.id));
  await waitFor(() => expect(find(`[data-automation-window="${one.id}"] [data-automation-toggle]`)).toBeTruthy());
}
const find = (selector: string) => document.querySelector<HTMLElement>(selector);
test("an automation opened beside a task leaves the Overview the task's, and its panes take turns in one tab", async () => {
  await deskWith(automation({ id: "A2", name: "Morning" }));
  const cards = () => [...document.querySelectorAll<HTMLElement>("[data-inbox-strip-card]")].map(card => card.dataset.inboxStripCard);
  const tabs = () => deskModel("T1").store.getState().tasks.T1!.open.map(tab => tab.id);
  expect(cards()).toContain("automations");
  const [before, opened] = [cards(), tabs()];
  fireEvent.click(find('[data-automation-pane="about"]')!);
  await waitFor(() => expect(find("[data-automation-about]")).toBeTruthy());
  expect(useViewStore.getState().view).toBe(automationAddress("A2", { pane: "about" }));
  expect(tabs()).toEqual(opened);
  expect(cards()).toEqual(before);
});

test("when it starts stands under the name on every pane", async () => {
  await deskWith(automation({ id: "A2", name: "Morning" }));
  const said = find("[data-automation-starts]")!.textContent;
  expect(said).toBeTruthy();
  fireEvent.click(find('[data-automation-pane="code"]')!);
  expect(find("[data-automation-starts]")!.textContent).toBe(said);
});

test("a draft's switch over its results leads to what turning it on waits for, in its settings", async () => {
  await deskWith(automation({ id: "A9", name: "Draft", enabled: false, everEnabled: false, needsBeforeEnable: true }));
  fireEvent.click(find("[data-automation-toggle]")!);
  await waitFor(() => expect(find('[data-automation-band="before-on"]')?.dataset.asked).toBe(""));
  expect(find('[data-automation-pane="about"]')?.getAttribute("aria-current")).toBe("page");
});

test("opened with the keyboard from the Overview's panel, a tab takes the focus", async () => {
  await deskWith(automation({ id: "A2", name: "Morning" }));
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList);
  const strip = find('[data-inbox-strip-card="automations"]')!;
  strip.focus();
  fireEvent.click(strip);
  const open = '[data-inbox-right-panel] [data-widget-open="automations"]';
  await waitFor(() => expect(find(open)).toBeTruthy());
  find(open)!.focus();
  fireEvent.click(find(open)!);
  await waitFor(() => expect(document.activeElement?.closest<HTMLElement>("[data-desk-tab]")?.dataset.deskTab).toBe("app-automations"));
});

test("an automation leads back to the automations while their tab is open, and to the results once it is closed", async () => {
  await deskWith(automation({ id: "A2", name: "Morning" }));
  const bar = () => find("[data-detail-bar]")!;
  const shown = () => deskModel("T1").store.getState().tasks.T1!;
  const open = () => shown().open.map(tab => tab.id);
  expect(bar().querySelector("[data-automations-open-screen]")).toBeTruthy();
  act(() => openAutomations());
  act(() => openAutomationBeside("A2"));
  await waitFor(() => expect(bar().querySelector("[data-automations-open-screen]")).toBeNull());
  const before = open();
  fireEvent.click(bar().querySelector("[data-detail-back]")!);
  expect(open()).toEqual(before);
  expect(Object.values(shown().shown)).toContain("automation-list");
  act(() => { closeDeskTabById("T1", "automation-list"); });
  act(() => openAutomationBeside("A2"));
  await waitFor(() => expect(bar().querySelector("[data-automations-open-screen]")).toBeTruthy());
  fireEvent.click(bar().querySelector("[data-detail-back]")!);
  expect(open()).toContain("app-automations");
});

test("on a phone an automation opens from the automations' tab", async () => {
  startI18n();
  onTestFinished(narrowScreen(true).restore);
  const data = screenData(tree({ tasks: [dto({ id: "T1", title: "Review work" })] })), one = automation({ id: "A2", name: "Morning" });
  seedAutomations(data, listOf([one]));
  seedOne(data, one);
  history.replaceState(null, "", "/?task=T1&view=automation-list&agent=1");
  render(<TestWorkspace data={data}><Workbench /></TestWorkspace>);
  await waitFor(() => expect(find('[data-automation-open="A2"]')).toBeTruthy());
  fireEvent.click(find('[data-automation-open="A2"]')!);
  await waitFor(() => expect(find('[data-automation-window="A2"] [data-automation-toggle]')).toBeTruthy());
});
