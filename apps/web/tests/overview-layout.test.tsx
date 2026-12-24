import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { CardChooser, OverviewStack } from "../src/features/inbox/OverviewStack";
import { moveCard, overviewLayout, type InboxSectionKey } from "../src/features/inbox/overview-layout";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });
beforeEach(() => overviewLayout.set({ order: ["checklist", "artifacts", "changes", "automations", "family", "dependencies", "stats", "context"], folded: [], shown: {} }));
afterEach(cleanup);

test("a card moves among the ones in view, and the ones this task does not show keep their places", () => {
  const inView: InboxSectionKey[] = ["checklist", "artifacts", "stats", "context"];
  const moved = moveCard(overviewLayout.get(), inView, "stats", 0);
  expect(moved.order).toEqual(["stats", "checklist", "changes", "automations", "family", "dependencies", "artifacts", "context"]);
});

test("Alt and an arrow key on a heading moves its card and keeps the focus on it; the ends stop it", () => {
  const cards = (["checklist", "stats"] as const).map((key) => ({
    key, label: key, node: <div data-widget-caption=""><button type="button" data-testid={key}>{key}</button></div>,
  }));
  const view = render(<OverviewStack cards={cards} />);
  const heading = view.getByTestId("stats");
  heading.focus();
  fireEvent.keyDown(heading, { key: "ArrowDown", altKey: true });
  expect(overviewLayout.get().order.indexOf("stats")).toBeGreaterThan(overviewLayout.get().order.indexOf("checklist"));
  fireEvent.keyDown(heading, { key: "ArrowUp", altKey: true });
  expect(overviewLayout.get().order.indexOf("stats")).toBeLessThan(overviewLayout.get().order.indexOf("checklist"));
  expect(document.activeElement).toBe(heading);
});

test("a card removed from the Overview can be added back from the end of the stack", () => {
  const cards = [{ key: "stats" as const, label: "Stats" }];
  const view = render(<CardChooser cards={cards} shown={new Set(["stats"] as const)} />);
  fireEvent.click(view.container.querySelector("[data-overview-choose]")!);
  const choice = () => document.querySelector('[data-overview-choice="stats"]')!;
  fireEvent.click(choice());
  expect(overviewLayout.get().shown).toEqual({ stats: false });
  view.rerender(<CardChooser cards={cards} shown={new Set()} />);
  expect(choice().getAttribute("aria-checked")).toBe("false");
  fireEvent.click(choice());
  expect(overviewLayout.get().shown).toEqual({ stats: true });
});
