import { createRef } from "react";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { useDeviceValue } from "../src/lib/device-storage";
import { CardChooser, OverviewStack } from "../src/features/inbox/OverviewStack";
import { foldCard, moveCard, orderWith, overviewLayout, showCard, type InboxSectionKey } from "../src/features/inbox/overview-layout";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
beforeEach(() => overviewLayout.set({ placed: ["checklist", "artifacts", "changes", "automations", "family", "dependencies", "stats", "context", "policy"], folded: [], shown: {} }));
afterEach(cleanup);

test("a card moves among the ones in view, and the ones this task does not show keep their places", () => {
  const inView: InboxSectionKey[] = ["checklist", "artifacts", "stats", "context"];
  const moved = moveCard(overviewLayout.get(), inView, "stats", 0);
  expect(moved.placed).toEqual(["stats", "checklist", "changes", "automations", "family", "dependencies", "artifacts", "context", "policy"]);
});

test("a group's card, which no saved order names, stands after the changes until it is moved", () => {
  const inView: InboxSectionKey[] = ["checklist", "changes", "group-3", "stats"];
  expect(orderWith(overviewLayout.get(), inView).slice(2, 4)).toEqual(["changes", "group-3"]);
  expect(moveCard(overviewLayout.get(), inView, "group-3", 0).placed.filter((key) => inView.includes(key))).toEqual(["group-3", "checklist", "changes", "stats"]);
});

test("Alt and an arrow key on a heading moves its card and keeps the focus on it; the ends stop it", () => {
  const cards = (["checklist", "stats"] as const).map((key) => ({
    key, label: key, node: <div data-widget-caption=""><button type="button" data-testid={key}>{key}</button></div>,
  }));
  const view = render(<OverviewStack list={createRef()} cards={cards} />);
  const heading = view.getByTestId("stats");
  heading.focus();
  fireEvent.keyDown(heading, { key: "ArrowDown", altKey: true });
  expect(overviewLayout.get().placed.indexOf("stats")).toBeGreaterThan(overviewLayout.get().placed.indexOf("checklist"));
  fireEvent.keyDown(heading, { key: "ArrowUp", altKey: true });
  expect(overviewLayout.get().placed.indexOf("stats")).toBeLessThan(overviewLayout.get().placed.indexOf("checklist"));
  expect(document.activeElement).toBe(heading);
});

test("a card removed from the Overview can be added back from the end of the stack", () => {
  const cards = [{ key: "stats" as const, label: "Stats" }];
  const onShow = (key: InboxSectionKey, on: boolean) => overviewLayout.set(showCard(overviewLayout.get(), key, on));
  const view = render(<CardChooser cards={cards} shown={new Set(["stats"] as const)} onShow={onShow} />);
  fireEvent.click(view.container.querySelector("[data-overview-choose]")!);
  const choice = () => document.querySelector('[data-overview-choice="stats"]')!;
  fireEvent.click(choice());
  expect(overviewLayout.get().shown).toEqual({ stats: false });
  view.rerender(<CardChooser cards={cards} shown={new Set()} onShow={onShow} />);
  expect(choice().getAttribute("aria-checked")).toBe("false");
  fireEvent.click(choice());
  expect(overviewLayout.get().shown).toEqual({ stats: true });
});

test("the order stays the app's own until a card is moved, and folding or adding one does not fix it", () => {
  overviewLayout.remove();
  overviewLayout.set(foldCard(showCard(overviewLayout.get(), "stats", false), "policy"));
  expect(overviewLayout.get().placed).toEqual([]);
  expect(orderWith(overviewLayout.get(), ["group-1"])).toEqual(["artifacts", "checklist", "family", "dependencies", "context", "stats", "changes", "group-1", "automations", "policy"]);
});

test("the list of cards moves one with the arrow keys on its handle, and puts the app's own order back", () => {
  overviewLayout.remove();
  const keys: InboxSectionKey[] = ["artifacts", "checklist", "stats"];
  const Chooser = () => {
    const layout = useDeviceValue(overviewLayout);
    return <CardChooser cards={orderWith(layout, keys).filter((key) => keys.includes(key)).map((key) => ({ key, label: key }))} shown={new Set(keys)} onShow={() => {}} />;
  };
  const view = render(<Chooser />);
  fireEvent.click(view.container.querySelector("[data-overview-choose]")!);
  const listed = () => [...document.querySelectorAll("[data-overview-choice]")].map((choice) => choice.getAttribute("data-overview-choice"));
  expect(listed()).toEqual(keys);
  const reset = document.querySelector<HTMLElement>("[data-overview-order-reset]")!;
  expect(reset.getAttribute("aria-disabled")).toBe("true");
  const handle = document.querySelector<HTMLElement>('[data-overview-move="stats"]')!;
  handle.focus();
  fireEvent.keyDown(handle, { key: "ArrowUp" });
  expect(listed()).toEqual(["artifacts", "stats", "checklist"]);
  expect(document.activeElement?.getAttribute("data-overview-move")).toBe("stats");
  expect(reset.getAttribute("aria-disabled")).toBe("false");
  reset.focus();
  fireEvent.click(reset);
  expect(listed()).toEqual(keys);
  expect(document.activeElement).toBe(reset);
});
