import { afterEach, expect, test, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { TaskChecklistView } from "@alpacawork/contract";
import { FeedWords, Today } from "@/features/reader/feed-context";
import { ChecklistOf, turnChecks, type TurnBoundary } from "@/features/reader/turns/turn-checks";
import { PastTurnCheckFooter, QuestionTurnChecks, ReviewDoneTurnChecks, TurnCheckIndexList, WorkingTurnChecks } from "@/features/reader/turns/TurnChecks";

afterEach(cleanup);

type Item = TaskChecklistView["groups"][number]["items"][number];
type Event = Item["events"][number];
const pin = { version: 1, generation: 1 };
const words = ((key: string, values?: { n?: number; k?: number; id?: string }) => {
  if (values?.n !== undefined && values?.k !== undefined) return `${key} ${values.n}/${values.k}`;
  if (values?.n !== undefined) return `${key} ${values.n}`;
  if (values?.id !== undefined) return `${key} ${values.id}`;
  return key;
}) as never;
const wrap = (children: ReactNode) => (
  <FeedWords.Provider value={{ reader: words, ui: words, people: words, locale: "en" }}>
    <Today.Provider value={Date.parse("2026-12-04T12:00:00Z")}>{children}</Today.Provider>
  </FeedWords.Provider>
);
let seq = 0;
const added = (at: string): Event => ({ seq: ++seq, item: 1, at, run: null, because: null, uncounted: null, kind: "added",
  detail: { pass: "p", how: "self", path: null, text: "t", source: { kind: "none" } } } as never);
const sent = (kind: "ok" | "ng", at: string): Event => ({ seq: ++seq, item: 1, at, run: null, because: null, uncounted: null, kind,
  detail: { ...pin, receivedVersion: 1, receivedGeneration: 1, how: "self", via: kind } } as never);
const item = (id: string, text: string, events: Event[]): Item => ({ id, text, pass: text, how: "self", path: null, source: { kind: "none" },
  version: 1, generation: 1, status: "unchecked", ngs: 0, events } as unknown as Item);
const checklist = (items: Item[]): TaskChecklistView => ({ summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, senders: {},
  groups: [{ path: null, summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, items }] });
const boundary = (key: string, from: string, to: string | null, number: number, live = false): TurnBoundary => ({ key, from, to, live, number });
const t = (minute: number) => new Date(Date.parse("2026-12-04T10:00:00Z") + minute * 60_000).toISOString();

test("the overview index is one summary row per checked turn and jumps to the turn when pressed", () => {
  const list = checklist([
    item("C1", "One", [added(t(10)), sent("ok", t(20))]),
    item("C2", "Two", [added(t(70)), sent("ng", t(80))]),
  ]);
  const turns = [boundary("T2", t(60), null, 2), boundary("T1", t(0), t(60), 1)];
  const jumped: string[] = [];
  const { container } = render(wrap(<TurnCheckIndexList checklist={list} turns={turns} mode="index" onSelectItem={() => {}} onJumpTurn={key => jumped.push(key)} />));
  expect(container.querySelector('[data-turn-check-index="index"]')).not.toBeNull();
  expect(container.querySelector("[data-turn-check-row]")).toBeNull();
  const rows = [...container.querySelectorAll<HTMLButtonElement>("[data-turn-index-row]")];
  expect(rows.map(row => row.dataset.turnIndexRow)).toEqual(["T2", "T1"]);
  rows[1]!.click();
  expect(jumped).toEqual(["T1"]);
});

test("the overview accordion opens the latest turn, folds past turns, and keeps earlier confirmed items folded", async () => {
  const list = checklist([
    item("C1", "One", [added(t(10)), sent("ok", t(20))]),
    item("C2", "Two", [added(t(70)), sent("ng", t(80))]),
    item("C3", "Earlier", [added(t(-100)), sent("ok", t(-90))]),
    item("C4", "Set aside", [added(t(-100)), { seq: 999, item: 1, at: t(-80), run: null, because: null, uncounted: null,
      kind: "excluded", detail: { ...pin, reason: "gone", trigger: "instruction" } } as never]),
  ]);
  const turns = [boundary("T2", t(60), null, 2), boundary("T1", t(0), t(60), 1)];
  const selected: string[] = [];
  const { container } = render(wrap(<TurnCheckIndexList checklist={list} turns={turns} mode="accordion" onSelectItem={id => selected.push(id)} />));
  const t2Toggle = container.querySelector<HTMLButtonElement>('[data-turn-accordion-toggle="T2"]')!;
  const t1Toggle = container.querySelector<HTMLButtonElement>('[data-turn-accordion-toggle="T1"]')!;
  expect(t2Toggle.getAttribute("aria-expanded")).toBe("true");
  expect(t1Toggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelectorAll("[data-turn-check-row]")).toHaveLength(1);
  expect(container.querySelector('[data-turn-check-row="C2"]')).not.toBeNull();
  t1Toggle.click();
  await waitFor(() => expect(t1Toggle.getAttribute("aria-expanded")).toBe("true"));
  container.querySelector<HTMLButtonElement>('[data-turn-check-row="C1"]')!.click();
  expect(selected).toEqual(["C1"]);
  // C3 was passed before the loaded turns, never touched by them; C4 was set aside.
  expect(container.querySelector("[data-turn-check-earlier]")?.textContent).toContain("turns.checklist.turnView.earlier 1");
  fireEvent.click(container.querySelector<HTMLButtonElement>("[data-turn-check-earlier] button")!);
  await waitFor(() => expect(container.querySelector('[data-turn-check-row="C3"]')).not.toBeNull());
  expect(container.querySelector('[data-turn-check-row="C4"]')).toBeNull();
});

test("working checks are expanded on a computer and folded on a phone with up to two NG checks shown", async () => {
  const items = [
    item("C1", "Fixed", [added(t(10)), sent("ng", t(15)), sent("ok", t(20))]),
    item("C2", "Second", [added(t(10)), sent("ng", t(15)), sent("ng", t(16))]),
    item("C3", "Third", [added(t(10)), sent("ng", t(15))]),
    item("C4", "Fourth", [added(t(10)), sent("ng", t(15))]),
    item("C5", "Later", [added(t(70))]),
  ];
  const list = checklist(items);
  const from = t(0);
  const ui = wrap(<ChecklistOf.Provider value={list}><WorkingTurnChecks from={from} onSelectItem={() => {}} /></ChecklistOf.Provider>);
  const desktop = render(ui);
  expect(desktop.container.querySelector("[data-turn-check-toggle]")?.getAttribute("aria-expanded")).toBe("true");
  expect(desktop.container.querySelectorAll("[data-turn-check-row]")).toHaveLength(5);
  cleanup();

  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === "(max-width: 700px)" }));
  const { container } = render(ui);
  const toggle = container.querySelector<HTMLButtonElement>("[data-turn-check-toggle]")!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  const preview = [...container.querySelectorAll<HTMLElement>("[data-turn-check-preview] [data-turn-check-row]")];
  expect(preview.map(row => row.dataset.turnCheckRow)).toEqual(["C2", "C3"]);
  toggle.click();
  await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
  expect(container.querySelector("[data-turn-check-preview]")).toBeNull();
  expect(container.querySelectorAll("[data-turn-check-row]").length).toBeGreaterThan(2);
});

test("review checks open by default as a green box, compacting to three rows on a phone", () => {
  const items = Array.from({ length: 5 }, (_, at) => item(`C${at + 1}`, `Check ${at + 1}`,
    [added(t(10)), sent(at % 2 ? "ng" : "ok", t(20)), sent("ok", t(30))]));
  const list = checklist(items);
  const checks = turnChecks(list, { from: t(0), to: t(30), inclusive: true })!;
  const desktop = render(wrap(<ReviewDoneTurnChecks checks={checks} onSelectItem={() => {}} />));
  expect(desktop.container.querySelector("[data-review-turn-checks]")?.className).toContain("bg-verdict-ok-wash");
  expect(desktop.container.querySelectorAll("[data-turn-check-row]")).toHaveLength(5);
  cleanup();

  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === "(max-width: 700px)" }));
  const phone = render(wrap(<ReviewDoneTurnChecks checks={checks} onSelectItem={() => {}} />));
  expect(phone.container.querySelectorAll("[data-turn-check-row]")).toHaveLength(3);
  expect(phone.container.querySelector("[data-turn-check-more]")).not.toBeNull();
  expect(phone.container.querySelector("[data-turn-check-toggle]")?.getAttribute("aria-expanded")).toBe("true");
});

test("a waiting question's checks stay folded until pressed, and checks with no active entries draw nothing", async () => {
  const list = checklist([item("C1", "One", [added(t(10)), sent("ng", t(15))])]);
  const checks = turnChecks(list, { from: t(0), to: t(30), inclusive: true })!;
  const selected: string[] = [];
  const { container } = render(wrap(<QuestionTurnChecks checks={checks} onSelectItem={id => selected.push(id)} />));
  const toggle = container.querySelector<HTMLButtonElement>("[data-turn-check-toggle]")!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector("[data-turn-check-row]")).toBeNull();
  toggle.click();
  await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
  container.querySelector<HTMLButtonElement>('[data-turn-check-row="C1"]')!.click();
  expect(selected).toEqual(["C1"]);

  const emptyList = checklist([item("C1", "One", [added(t(-100)), sent("ok", t(-90))])]);
  const empty = turnChecks(emptyList, { from: t(0), to: t(30), inclusive: true })!;
  expect(empty.total).toBe(0);
  const footer = render(wrap(<PastTurnCheckFooter checks={empty} turnNumber={1} onSelectItem={() => {}} />));
  expect(footer.container.querySelector("[data-turn-check-footer]")).toBeNull();
});

test("the overview accordion resets its open turn when switching tasks and handles empty-to-loaded checklist transitions", () => {
  const turnsA = [boundary("A1", t(0), null, 1)];
  const listA = checklist([item("C1", "Alpha", [added(t(5)), sent("ng", t(10))])]);
  const turnsB = [boundary("B2", t(60), null, 2), boundary("B1", t(0), t(60), 1)];
  const listB = checklist([
    item("C1", "Beta 1", [added(t(5)), sent("ok", t(10))]),
    item("C2", "Beta 2", [added(t(65)), sent("ng", t(70))]),
  ]);
  const { container, rerender } = render(wrap(
    <TurnCheckIndexList taskId="T1" checklist={null} turns={turnsA} mode="accordion" onSelectItem={() => {}} />,
  ));
  expect(container.querySelector("[data-turn-check-index]")).toBeNull();
  rerender(wrap(
    <TurnCheckIndexList taskId="T1" checklist={listA} turns={turnsA} mode="accordion" onSelectItem={() => {}} />,
  ));
  expect(container.querySelector<HTMLButtonElement>('[data-turn-accordion-toggle="A1"]')?.getAttribute("aria-expanded")).toBe("true");
  rerender(wrap(
    <TurnCheckIndexList taskId="T2" checklist={listB} turns={turnsB} mode="accordion" onSelectItem={() => {}} />,
  ));
  expect(container.querySelector<HTMLButtonElement>('[data-turn-accordion-toggle="B2"]')?.getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelector<HTMLButtonElement>('[data-turn-accordion-toggle="B1"]')?.getAttribute("aria-expanded")).toBe("false");
});
