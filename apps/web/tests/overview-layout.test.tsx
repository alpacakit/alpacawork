import { createRef } from "react";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { CardChooser, OverviewStack } from "../src/features/inbox/OverviewStack";
import { moveCard, orderWith, overviewLayout, showCard, type OverviewCardKey } from "../src/features/inbox/overview-layout";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
beforeEach(() => overviewLayout.set({ order: ["checklist", "artifacts", "changes", "automations", "family", "dependencies", "stats", "context", "policy"], folded: [], shown: {} }));
afterEach(cleanup);

test("a card moves among the ones in view, and the ones this task does not show keep their places", () => {
  const inView: OverviewCardKey[] = ["checklist", "artifacts", "stats", "context"];
  const moved = moveCard(overviewLayout.get(), inView, "stats", 0);
  expect(moved.order.filter((key) => !key.startsWith("automation-"))).toEqual(["stats", "checklist", "changes", "automations", "family", "dependencies", "artifacts", "context", "policy"]);
});

test("a group's card, which no saved order names, stands first until it is moved", () => {
  const inView: OverviewCardKey[] = ["group-3", "checklist", "stats"];
  expect(orderWith(overviewLayout.get(), inView)[0]).toBe("group-3");
  expect(moveCard(overviewLayout.get(), inView, "group-3", 2).order.filter((key) => inView.includes(key))).toEqual(["checklist", "stats", "group-3"]);
});

test("Alt and an arrow key on a heading moves its card and keeps the focus on it; the ends stop it", () => {
  const cards = (["checklist", "stats"] as const).map((key) => ({
    key, label: key, node: <div data-widget-caption=""><button type="button" data-testid={key}>{key}</button></div>,
  }));
  const view = render(<OverviewStack list={createRef()} cards={cards} />);
  const heading = view.getByTestId("stats");
  heading.focus();
  fireEvent.keyDown(heading, { key: "ArrowDown", altKey: true });
  expect(overviewLayout.get().order.indexOf("stats")).toBeGreaterThan(overviewLayout.get().order.indexOf("checklist"));
  fireEvent.keyDown(heading, { key: "ArrowUp", altKey: true });
  expect(overviewLayout.get().order.indexOf("stats")).toBeLessThan(overviewLayout.get().order.indexOf("checklist"));
  expect(document.activeElement).toBe(heading);
});

test("a card removed from the Overview can be added back from the end of the stack", () => {
  const cards = [{ key: "stats" as OverviewCardKey, label: "Stats" }];
  const onShow = (key: OverviewCardKey, on: boolean) => overviewLayout.set(showCard(overviewLayout.get(), key, on));
  const view = render(<CardChooser cards={cards} shown={new Set<OverviewCardKey>(["stats"])} onShow={onShow} />);
  fireEvent.click(view.container.querySelector("[data-overview-choose]")!);
  const choice = () => document.querySelector('[data-overview-choice="stats"]')!;
  fireEvent.click(choice());
  expect(overviewLayout.get().shown).toEqual({ stats: false });
  view.rerender(<CardChooser cards={cards} shown={new Set<OverviewCardKey>()} onShow={onShow} />);
  expect(choice().getAttribute("aria-checked")).toBe("false");
  fireEvent.click(choice());
  expect(overviewLayout.get().shown).toEqual({ stats: true });
});
