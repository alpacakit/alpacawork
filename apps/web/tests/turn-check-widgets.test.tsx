import { afterEach, expect, test, vi } from "vitest";
import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { TaskChecklistView } from "@alpacawork/contract";
import { FeedWords, Today } from "@/features/reader/feed-context";
import { FeedChosenContext, FeedChosenStore, FeedTurnKey } from "@/features/reader/feed-chosen";
import { ChecklistOf, EMPTY_CHECKLIST, turnChecks, type TurnBoundary } from "@/features/reader/turns/turn-checks";
import { openCheckKey, PastTurnCheckFooter, QuestionTurnChecks, ReviewDoneTurnChecks, TurnCheckIndexList, WorkingTurnChecks } from "@/features/reader/turns/TurnChecks";

afterEach(cleanup);

type Item = TaskChecklistView["groups"][number]["items"][number];
type Event = Item["events"][number];
const pin = { version: 1, generation: 1 };
const words = ((key: string, values?: { n?: number; k?: number; count?: number; id?: string; at?: string }) => {
  const num = values?.k ?? values?.count;
  if (values?.n !== undefined && num !== undefined) return `${key} ${values.n}/${num}`;
  if (values?.at !== undefined && num !== undefined) return `${key} ${values.at}/${num}`;
  if (values?.n !== undefined) return `${key} ${values.n}`;
  if (num !== undefined) return `${key} ${num}`;
  if (values?.id !== undefined) return `${key} ${values.id}`;
  return key;
}) as never;
const turnKey = "turn:test";
function TestFeed({ children }: { children: ReactNode }) {
  const [chosen] = useState(() => new FeedChosenStore("T1"));
  return (
    <FeedWords.Provider value={{ reader: words, ui: words, people: words, locale: "en" }}>
      <Today.Provider value={Date.parse("2026-12-04T12:00:00Z")}>
        <FeedChosenContext.Provider value={chosen}>
          <FeedTurnKey.Provider value={turnKey}>{children}</FeedTurnKey.Provider>
        </FeedChosenContext.Provider>
      </Today.Provider>
    </FeedWords.Provider>
  );
}
const wrap = (children: ReactNode) => <TestFeed>{children}</TestFeed>;
let seq = 0;
const added = (at: string): Event => ({ seq: ++seq, item: 1, at, run: null, because: null, uncounted: null, kind: "added",
  detail: { pass: "p", how: "self", path: null, text: "t", source: { kind: "none" } } } as never);
const sent = (kind: "ok" | "ng", at: string): Event => ({ seq: ++seq, item: 1, at, run: null, because: null, uncounted: null, kind,
  detail: { ...pin, receivedVersion: 1, receivedGeneration: 1, how: "self", via: kind } } as never);
const item = (id: string, text: string, events: Event[]): Item => ({ id, text, pass: text, how: "self", path: null, source: { kind: "none" },
  version: 1, generation: 1, status: "unchecked", ngs: 0, events } as unknown as Item);
const checklist = (items: Item[]): TaskChecklistView => ({ summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, senders: {},
  groups: [{ path: null, summary: { unchecked: 0, ok: 0, ng: 0, excluded: 0 }, items }] });
const boundary = (key: string, from: string, to: string | null, number: number, live = false): TurnBoundary => ({ key, from, to, live, number, title: "" });
const t = (minute: number) => new Date(Date.parse("2026-12-04T10:00:00Z") + minute * 60_000).toISOString();

test("the turn list tab opens the newest turn that checked anything, all of it, and goes to History from its own button", () => {
  const many = Array.from({ length: 8 }, (_, index) => item(`C${index + 2}`, `Check ${index}`, [added(t(70)), sent("ok", t(80))]));
  const list = checklist([item("C1", "One", [added(t(10)), sent("ok", t(20))]), ...many]);
  const turns = [boundary("T3", t(120), null, 3), boundary("T2", t(60), t(120), 2), boundary("T1", t(0), t(60), 1)];
  const jumped: string[] = [];
  const { container } = render(wrap(<TurnCheckIndexList checklist={list} turns={turns} mode="tab"
    onSelectItem={() => {}} onJumpTurn={key => jumped.push(key)} />));
  const toggle = (key: string) => container.querySelector<HTMLButtonElement>(`[data-turn-accordion-toggle="${key}"]`);
  const open = () => ["T3", "T2", "T1"].filter(key => toggle(key)?.getAttribute("aria-expanded") === "true");
  expect(toggle("T3")).toBeNull();
  expect(open()).toEqual(["T2"]);
  expect(container.querySelectorAll("[data-turn-check-row]")).toHaveLength(8);
  fireEvent.click(toggle("T2")!);
  expect(open()).toEqual([]);
  expect(jumped).toEqual([]);
  // A turn that checked nothing can still be gone to.
  fireEvent.click(container.querySelector('[data-turn-index-row="T3"] [data-turn-jump]')!);
  expect(jumped).toEqual(["T3"]);
});

test("the turn list tab says why a check failed and marks the one open beside it", () => {
  const failed = sent("ng", t(20));
  Object.assign(failed.detail, { note: "Cut off at 390px" });
  const list = checklist([item("C1", "One", [added(t(10)), failed]), item("C2", "Two", [added(t(10)), sent("ok", t(20))])]);
  const view = (mode: "tab" | "overview", openCheck?: string) => wrap(<TurnCheckIndexList checklist={list} turns={[boundary("T1", t(0), t(60), 1)]} mode={mode}
    openCheck={openCheck} onSelectItem={() => {}} />);
  const { container, rerender } = render(view("tab", openCheckKey("C1")));
  const reasons = () => [...container.querySelectorAll("[data-turn-check-reason]")].map(reason => reason.textContent);
  const current = () => [...container.querySelectorAll('[data-turn-check-row][aria-current="true"]')].map(row => row.getAttribute("data-turn-check-row"));
  expect(reasons()).toEqual(["Cut off at 390px"]);
  expect(current()).toEqual(["C1"]);
  rerender(view("tab", openCheckKey("C1", failed.seq)));
  expect(current()).toEqual(["C1"]);
  // An earlier result of it is what is open, which this turn's row is not.
  rerender(view("tab", openCheckKey("C1", failed.seq - 1)));
  expect(current()).toEqual([]);
  rerender(view("overview"));
  expect(reasons()).toEqual([]);
  // Under Earlier checks, which no turn listed here holds, the same: opened at its latest result or as it stands now.
  const earlier = (openCheck: string) => wrap(<TurnCheckIndexList checklist={list} turns={[boundary("T2", t(60), t(120), 2)]} mode="tab"
    openCheck={openCheck} onSelectItem={() => {}} />);
  rerender(earlier(openCheckKey("C1", failed.seq)));
  for (const fold of container.querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]')) fireEvent.click(fold);
  expect(current()).toEqual(["C1"]);
  rerender(earlier(openCheckKey("C1")));
  expect(current()).toEqual(["C1"]);
});

test("a turn that comes in while the turn list is read stays folded", () => {
  const first = item("C1", "One", [added(t(10)), sent("ok", t(20))]), second = item("C2", "Two", [added(t(70)), sent("ok", t(80))]);
  const t1 = boundary("T1", t(0), t(60), 1), t2 = boundary("T2", t(60), null, 2);
  const view = (items: Item[], turns: TurnBoundary[]) => wrap(<TurnCheckIndexList checklist={checklist(items)} turns={turns} mode="tab" onSelectItem={() => {}} />);
  const { container, rerender } = render(view([first], [t1]));
  const open = (key: string) => container.querySelector(`[data-turn-accordion-toggle="${key}"]`)?.getAttribute("aria-expanded");
  expect(open("T1")).toBe("true");
  rerender(view([first, second], [t2, t1]));
  expect([open("T2"), open("T1")]).toEqual(["false", "true"]);
});

test("loading more turns keeps the fold open until switching tasks", () => {
  const list = checklist([item("C1", "Earlier check", [added(t(-100)), sent("ok", t(-90))])]);
  const newest = boundary("T2", t(60), null, 2);
  const older = boundary("T1", t(0), t(60), 1);
  const load = vi.fn();
  const view = (taskId: string, turns: TurnBoundary[], hasOlderTurns: boolean) => wrap(
    <TurnCheckIndexList checklist={list} turns={turns} taskId={taskId} mode="tab"
      initialVisibleTurns={1} hasOlderTurns={hasOlderTurns} onLoadOlder={load} onSelectItem={() => {}} />,
  );
  const { container, getByRole, rerender } = render(view("A", [newest, older], true));
  fireEvent.click(getByRole("button", { name: /turnView\.olderTurns\s*1\+$/ }));
  expect(load).not.toHaveBeenCalled();
  expect(getByRole("button", { name: /turnView\.olderTurns\s*1\+$/ }).getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelector('[data-turn-index-row="T1"]')).not.toBeNull();
  fireEvent.click(getByRole("button", { name: "turns.checklist.turnView.loadOlder" }));
  expect(load).toHaveBeenCalledTimes(1);
  rerender(view("A", [newest, older], false));
  expect(getByRole("button", { name: /turnView\.olderTurns\s*1$/ }).getAttribute("aria-expanded")).toBe("true");
  rerender(view("B", [newest, older], false));
  expect(getByRole("button", { name: /turnView\.olderTurns\s*1$/ }).getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector('[data-turn-index-row="T1"]')).toBeNull();
  rerender(view("C", [newest], false));
  expect(container.querySelector("[data-turn-older-toggle]")).toBeNull();
  expect(getByRole("button", { name: /turnView\.earlier\s*1$/ }).getAttribute("aria-expanded")).toBe("false");
});

test("the turn list shows the History tag, title, start time, progress and current location", () => {
  const list = checklist([
    item("C1", "One", [added(t(10)), sent("ok", t(20))]),
    item("C2", "Two", [added(t(70)), sent("ng", t(80))]),
  ]);
  const turns = [boundary("T8", t(60), null, 8, true), { ...boundary("T7", t(0), t(60), 7), title: "The receipt is ready" }];
  const { container } = render(wrap(<TurnCheckIndexList checklist={list} turns={turns} mode="tab" focusedTurn="T7" onSelectItem={() => {}} onJumpTurn={() => {}} />));
  const rows = [...container.querySelectorAll<HTMLElement>("[data-turn-index-row]")];
  expect(rows[0]!.querySelector('[data-turn-tag="8"]')).not.toBeNull();
  expect(rows[0]!.textContent).toContain("turns.checklist.turnView.currentTurn");
  expect(rows[0]!.textContent).not.toContain("turns.checklist.turnView.noReport");
  expect(rows[0]!.querySelector("time")?.dateTime).toBe(t(60));
  expect(rows[1]!.querySelector('[data-turn-tag="7"]')).not.toBeNull();
  expect(rows[1]!.textContent).toContain("The receipt is ready");
  expect(rows[1]!.textContent).not.toContain("turns.checklist.turnView.currentTurn");
  expect(rows[1]!.querySelector("time")?.dateTime).toBe(t(0));
  expect(rows[1]!.querySelector("[data-turn-check-progress]")).not.toBeNull();
  expect(container.querySelector('[aria-current="location"]')?.getAttribute("data-turn-accordion-toggle")).toBe("T7");
});

test("the overview accordion keeps turns folded initially and keeps earlier confirmed items folded", async () => {
  const list = checklist([
    item("C1", "One", [added(t(10)), sent("ok", t(20))]),
    item("C2", "Two", [added(t(70)), sent("ng", t(80))]),
    item("C3", "Earlier", [added(t(-100)), sent("ok", t(-90))]),
    item("C4", "Set aside", [added(t(-100)), { seq: 999, item: 1, at: t(-80), run: null, because: null, uncounted: null,
      kind: "excluded", detail: { ...pin, reason: "gone", trigger: "instruction" } } as never]),
  ]);
  const turns = [boundary("T2", t(60), null, 2), boundary("T1", t(0), t(60), 1)];
  const selected: string[] = [];
  const { container, getByRole } = render(wrap(<TurnCheckIndexList checklist={list} turns={turns} mode="overview"
    initialVisibleTurns={1} onSelectItem={id => selected.push(id)} />));
  const t2Toggle = container.querySelector<HTMLButtonElement>('[data-turn-accordion-toggle="T2"]')!;
  expect(t2Toggle.getAttribute("aria-expanded")).toBe("false");
  expect(t2Toggle.querySelector('[data-icon="down"]')).not.toBeNull();
  expect(t2Toggle.querySelector("[data-turn-check-progress]")).not.toBeNull();
  expect(container.querySelector('[data-turn-accordion-toggle="T1"]')).toBeNull();
  expect(container.querySelector("[data-turn-check-earlier]")).toBeNull();
  expect(container.querySelectorAll("[data-turn-check-row]")).toHaveLength(0);
  fireEvent.click(t2Toggle);
  expect(t2Toggle.getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelector('[data-turn-check-row="C2"]')).not.toBeNull();
  fireEvent.click(t2Toggle);
  expect(t2Toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(getByRole("button", { name: /turnView\.olderTurns\s*1$/ }));
  const t1Toggle = container.querySelector<HTMLButtonElement>('[data-turn-accordion-toggle="T1"]')!;
  expect(t1Toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(t1Toggle);
  expect(t1Toggle.getAttribute("aria-expanded")).toBe("true");
  container.querySelector<HTMLButtonElement>('[data-turn-check-row="C1"]')!.click();
  expect(selected).toEqual(["C1"]);
  // C3 was passed before the loaded turns, never touched by them; C4 was set aside.
  expect(container.querySelector("[data-turn-check-earlier]")?.textContent).toMatch(/turnView\.earlier\s*1/);
  fireEvent.click(container.querySelector<HTMLButtonElement>("[data-turn-check-earlier] button")!);
  await waitFor(() => expect(container.querySelector('[data-turn-check-row="C3"]')).not.toBeNull());
  expect(container.querySelector('[data-turn-check-row="C4"]')).toBeNull();
});

test("the overview accordion says which checks are unread, on the folds over them too", async () => {
  const list = checklist([
    item("C1", "Failed twice", [added(t(10)), sent("ng", t(20)), sent("ng", t(80))]),
    item("C2", "Read", [added(t(70)), sent("ok", t(75))]),
    item("C3", "Earlier", [added(t(-100)), sent("ok", t(-90))]),
  ]);
  const turns = [boundary("T2", t(60), null, 2), boundary("T1", t(0), t(60), 1)];
  const { container, getByRole } = render(wrap(<TurnCheckIndexList checklist={list} turns={turns} mode="overview"
    initialVisibleTurns={1} unread={id => id === "C1"} onSelectItem={() => {}} />));
  const bold = () => [...container.querySelectorAll("[data-turn-check-row]")].filter(row => row.querySelector(".font-semibold.text-ink")).map(row => row.getAttribute("data-turn-check-row"));
  const toggle = (key: string) => container.querySelector<HTMLButtonElement>(`[data-turn-accordion-toggle="${key}"]`)!;
  expect(toggle("T2").querySelector(".bg-new")).not.toBeNull();
  fireEvent.click(toggle("T2"));
  expect(toggle("T2").querySelector(".bg-new")).toBeNull();
  expect(bold()).toEqual(["C1"]);
  // The older turn holds C1's first failure, which is not the news.
  fireEvent.click(getByRole("button", { name: /turnView\.olderTurns\s*1$/ }));
  expect(toggle("T1").querySelector(".bg-new")).toBeNull();
  fireEvent.click(toggle("T1"));
  expect(container.querySelectorAll('[data-turn-check-row="C1"]')).toHaveLength(2);
  expect(bold()).toEqual(["C1"]);
});

test("a check being checked shows its mark and is counted as such, and an NG looked at again is one of them whose row still says NG", () => {
  const checking = (each: Item): Item => ({ ...each, checking: "R7" });
  const list = checklist([
    item("C1", "Waits", [added(t(10))]),
    checking(item("C2", "Begun", [added(t(10))])),
    checking(item("C3", "Failed, looked at again", [added(t(10)), sent("ng", t(20))])),
  ]);
  const { container, getByRole } = render(wrap(<ChecklistOf.Provider value={list}><WorkingTurnChecks turnKey={turnKey} turnNumber={3} from={t(0)} onSelectItem={() => {}} /></ChecklistOf.Provider>));
  const rows = [...container.querySelectorAll<HTMLElement>("[data-turn-check-row]")];
  expect(rows.map(row => [row.dataset.turnCheckRow, row.querySelector<HTMLElement>("[data-check-mark]")!.dataset.checkMark])).toEqual([["C3", "checking"], ["C2", "checking"], ["C1", "unchecked"]]);
  expect(rows[0]!.textContent).toContain("turns.checklist.status.ng");
  expect(rows[1]!.textContent).not.toContain("turns.checklist.status.ng");
  getByRole("button", { name: /workingLabel 3.*checklist\.checking 2.*unchecked 1/ });
});

test("working checks toggle cleanly on both computer and phone without out-of-band preview rows", async () => {
  const items = [
    item("C1", "Fixed", [added(t(10)), sent("ng", t(15)), sent("ok", t(20))]),
    item("C2", "Second", [added(t(10)), sent("ng", t(15)), sent("ng", t(16))]),
    item("C3", "Third", [added(t(10)), sent("ng", t(15))]),
    item("C4", "Fourth", [added(t(10)), sent("ng", t(15))]),
    item("C5", "Later", [added(t(70))]),
  ];
  const list = checklist(items);
  const from = t(0);
  const ui = wrap(<ChecklistOf.Provider value={list}><WorkingTurnChecks turnKey={turnKey} turnNumber={3} from={from} onSelectItem={() => {}} /></ChecklistOf.Provider>);
  const desktop = render(ui);
  const name = /workingLabel 3.*turn\.ok 1.*ng 3.*unchecked 1/;
  const desktopToggle = desktop.getByRole("button", { name });
  expect(desktopToggle.getAttribute("aria-expanded")).toBe("true");
  expect(desktop.container.querySelectorAll("[data-turn-check-row]")).toHaveLength(5);
  expect(desktop.container.querySelector("[data-turn-check-preview]")).toBeNull();
  fireEvent.click(desktopToggle);
  await waitFor(() => expect(desktopToggle.getAttribute("aria-expanded")).toBe("false"));
  expect(desktop.container.querySelector('[data-disclosure-body][data-open="false"]')).not.toBeNull();
  expect(desktop.container.querySelector("[data-turn-check-preview]")).toBeNull();
  fireEvent.click(desktopToggle);
  await waitFor(() => expect(desktopToggle.getAttribute("aria-expanded")).toBe("true"));
  expect(desktop.container.querySelector('[data-disclosure-body][data-open="true"]')).not.toBeNull();
  cleanup();

  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === "(max-width: 700px)" }));
  const { container, getByRole } = render(ui);
  const toggle = getByRole("button", { name });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector("[data-turn-check-preview]")).toBeNull();
  expect(container.querySelectorAll("[data-turn-check-row]")).toHaveLength(0);
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
  expect(container.querySelectorAll("[data-turn-check-row]").length).toBeGreaterThan(2);
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("false"));
  expect(container.querySelector('[data-disclosure-body][data-open="false"]')).not.toBeNull();
});

test("expanding more items with a representative OK check never renders duplicate row IDs", async () => {
  const items = [
    item("C1", "NG 1", [added(t(1)), sent("ng", t(2))]),
    item("C2", "NG 2", [added(t(1)), sent("ng", t(2))]),
    item("C3", "NG 3", [added(t(1)), sent("ng", t(2))]),
    item("C4", "NG 4", [added(t(1)), sent("ng", t(2))]),
    item("C5", "NG 5", [added(t(1)), sent("ng", t(2))]),
    item("C6", "Unchecked 6", [added(t(1))]),
    item("C7", "OK 7", [added(t(1)), sent("ok", t(3))]),
    item("C8", "OK 8", [added(t(1)), sent("ok", t(4))]),
  ];
  const list = checklist(items);
  const { container } = render(wrap(
    <ChecklistOf.Provider value={list}>
      <WorkingTurnChecks turnKey={turnKey} turnNumber={1} from={t(0)} onSelectItem={() => {}} />
    </ChecklistOf.Provider>,
  ));
  const rowIds = () => [...container.querySelectorAll<HTMLElement>("[data-turn-check-row]")].map(el => el.dataset.turnCheckRow);
  expect(rowIds()).toEqual(["C1", "C2", "C3", "C4", "C5", "C7"]);
  const more = container.querySelector<HTMLButtonElement>("[data-turn-check-more]")!;
  fireEvent.click(more);
  await waitFor(() => expect(more.getAttribute("aria-expanded")).toBe("true"));
  const expandedIds = rowIds();
  expect(expandedIds).toEqual(["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8"]);
  expect(new Set(expandedIds).size).toBe(expandedIds.length);
  fireEvent.click(more);
  await waitFor(() => expect(more.getAttribute("aria-expanded")).toBe("false"));
  // Even while DisclosureBody keeps mounted rows during exit, each check ID appears at most once.
  const closingIds = rowIds();
  expect(new Set(closingIds).size).toBe(closingIds.length);
  cleanup();

  // Two sections (target + added): both unfold without duplicating representative OKs or prefix rows.
  const twoSections = checklist([
    item("C1", "Target NG 1", [added(t(-30)), sent("ng", t(-20))]),
    item("C2", "Target NG 2", [added(t(-30)), sent("ng", t(-20))]),
    item("C3", "Target NG 3", [added(t(-30)), sent("ng", t(-20))]),
    item("C4", "Target OK 4", [added(t(-30)), sent("ng", t(-20)), sent("ok", t(5))]),
    item("C5", "Added NG 1", [added(t(1)), sent("ng", t(2))]),
    item("C6", "Added NG 2", [added(t(1)), sent("ng", t(2))]),
    item("C7", "Added NG 3", [added(t(1)), sent("ng", t(2))]),
    item("C8", "Added Unchecked", [added(t(1))]),
  ]);
  const two = render(wrap(
    <ChecklistOf.Provider value={twoSections}>
      <WorkingTurnChecks turnKey={turnKey} turnNumber={2} from={t(0)} onSelectItem={() => {}} />
    </ChecklistOf.Provider>,
  ));
  const twoIds = () => [...two.container.querySelectorAll<HTMLElement>("[data-turn-check-row]")].map(el => el.dataset.turnCheckRow);
  expect(twoIds()).toEqual(["C1", "C2", "C4", "C5", "C6", "C7"]);
  const twoMore = two.container.querySelector<HTMLButtonElement>("[data-turn-check-more]")!;
  fireEvent.click(twoMore);
  await waitFor(() => expect(twoMore.getAttribute("aria-expanded")).toBe("true"));
  expect(twoIds()).toEqual(["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8"]);
  cleanup();

  // Within cap: all items stay visible with no show-more toggle.
  const small = render(wrap(
    <ChecklistOf.Provider value={checklist([item("C1", "One", [added(t(1)), sent("ok", t(2))])])}>
      <WorkingTurnChecks turnKey={turnKey} turnNumber={3} from={t(0)} onSelectItem={() => {}} />
    </ChecklistOf.Provider>,
  ));
  expect(small.container.querySelectorAll("[data-turn-check-row]")).toHaveLength(1);
  expect(small.container.querySelector("[data-turn-check-more]")).toBeNull();
});

test("review checks open by default in all-passed state, compacting to three rows on a phone", () => {
  const longText = "Check that the full result remains readable when this check is opened from a narrow report card";
  const items = Array.from({ length: 5 }, (_, at) => item(`C${at + 1}`, at === 0 ? longText : `Check ${at + 1}`,
    [added(t(10)), sent(at % 2 ? "ng" : "ok", t(20)), sent("ok", t(30))]));
  const list = checklist(items);
  const checks = turnChecks(list, { from: t(0), to: t(30), inclusive: true })!;
  const desktop = render(wrap(<ReviewDoneTurnChecks checks={checks} onSelectItem={() => {}} />));
  expect(desktop.container.querySelector("[data-review-turn-checks]")?.hasAttribute("data-turn-check-all-ok")).toBe(true);
  expect(desktop.container.querySelector("[data-turn-check-toggle]")?.textContent).toContain("turns.checklist.turnView.checksLabel 5");
  expect(desktop.container.querySelectorAll("[data-turn-check-row]")).toHaveLength(5);
  cleanup();

  const original = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...original(query), matches: query === "(max-width: 700px)" }));
  const onSelectItem = vi.fn();
  const phone = render(wrap(<ReviewDoneTurnChecks checks={checks} onSelectItem={onSelectItem} />));
  expect(phone.container.querySelectorAll("[data-turn-check-row]")).toHaveLength(3);
  expect(phone.container.querySelector("[data-turn-check-more]")).not.toBeNull();
  expect(phone.container.querySelector("[data-turn-check-toggle]")?.getAttribute("aria-expanded")).toBe("true");
  phone.getByRole("button", { name: new RegExp(longText) }).click();
  expect(onSelectItem).toHaveBeenCalledWith("C1", undefined);
});

test("a waiting question's checks stay folded until pressed, and 0-check turns render static empty bars across turn states", async () => {
  const list = checklist([item("C1", "One", [added(t(10)), sent("ng", t(15))])]);
  const checks = turnChecks(list, { from: t(0), to: t(30), inclusive: true });
  const selected: string[] = [];
  const { container } = render(wrap(<QuestionTurnChecks checks={checks} onSelectItem={id => selected.push(id)} />));
  const toggle = container.querySelector<HTMLButtonElement>("[data-turn-check-toggle]")!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.textContent).toContain("turns.checklist.turnView.checksLabel 1");
  expect(container.querySelector("[data-turn-check-row]")).toBeNull();
  toggle.click();
  await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
  container.querySelector<HTMLButtonElement>('[data-turn-check-row="C1"]')!.click();
  expect(selected).toEqual(["C1"]);
  cleanup();

  const emptyList = checklist([item("C1", "One", [added(t(-100)), sent("ok", t(-90))])]);
  const empty = turnChecks(emptyList, { from: t(0), to: t(30), inclusive: true });
  expect(empty.total).toBe(0);

  const past = render(wrap(<PastTurnCheckFooter checks={empty} turnNumber={1} onSelectItem={() => {}} />));
  expect(past.container.querySelector('[data-turn-check-static="past"]')).not.toBeNull();
  expect(past.container.querySelector("[data-turn-check-empty]")?.textContent).toBe("turns.checklist.turnView.noneInTurn");
  expect(past.container.querySelector("[data-turn-check-toggle]")).toBeNull();
  // Resultless standalone footer keeps semibold ink to match the standalone WorkRow header above it.
  expect(past.container.querySelector(".history-footer-title")).toBeNull();
  expect(past.container.querySelector(".font-semibold.text-ink")?.textContent).toContain("turns.checklist.turnView.turnLabel 1/0");
  cleanup();

  // Embedded inside a result row (framed card or unframed AI-addressed question), the heading uses the quiet footer style.
  const embeddedPast = render(wrap(<PastTurnCheckFooter checks={empty} onSelectItem={() => {}} embedded />));
  expect(embeddedPast.container.querySelector(".history-footer-title")?.textContent).toContain("turns.checklist.turnView.checksLabel 0");
  cleanup();

  const question = render(wrap(<QuestionTurnChecks checks={empty} onSelectItem={() => {}} />));
  expect(question.container.querySelector('[data-turn-check-static="question"]')).not.toBeNull();
  expect(question.container.textContent).toContain("turns.checklist.turnView.checksLabel 0");
  expect(question.container.querySelector("[data-turn-check-empty]")).not.toBeNull();
  expect(question.container.querySelector("[data-turn-check-toggle]")).toBeNull();
  cleanup();

  const review = render(wrap(<ReviewDoneTurnChecks checks={empty} onSelectItem={() => {}} />));
  expect(review.container.querySelector("[data-review-turn-checks]")?.hasAttribute("data-turn-check-all-ok")).toBe(false);
  expect(review.container.querySelector('[data-turn-check-static="review"]')).not.toBeNull();
  expect(review.container.textContent).toContain("turns.checklist.turnView.checksLabel 0");
  expect(review.container.querySelector("[data-turn-check-empty]")).not.toBeNull();
  expect(review.container.querySelector("[data-turn-check-toggle]")).toBeNull();
  cleanup();

  const working = render(wrap(<ChecklistOf.Provider value={EMPTY_CHECKLIST}><WorkingTurnChecks turnKey={turnKey} turnNumber={3} from={t(0)} onSelectItem={() => {}} /></ChecklistOf.Provider>));
  expect(working.container.querySelector('[data-turn-check-static="working"]')).not.toBeNull();
  expect(working.container.textContent).toContain("turns.checklist.turnView.workingLabel 3");
  expect(working.container.querySelector('[data-turn-check-for="turn:test"]')).not.toBeNull();
  expect(working.container.querySelector("[data-turn-check-empty]")).not.toBeNull();
  expect(working.container.querySelector("[data-turn-check-toggle]")).toBeNull();
  expect(working.container.querySelector("[data-turn-check-preview]")).toBeNull();
  expect(working.container.querySelector("[data-turn-check-progress]")).toBeNull();
});

test("review checks fall back from the passed header to actual counts when NG or unchecked checks exist in the turn", async () => {
  const list = checklist([
    item("C1", "Added NG after report", [added(t(35)), sent("ng", t(40))]),
    item("C2", "Added unchecked after report", [added(t(45))]),
  ]);
  const checks = turnChecks(list, { from: t(0) });
  const { container } = render(wrap(<ReviewDoneTurnChecks checks={checks} onSelectItem={() => {}} />));
  const box = container.querySelector<HTMLElement>("[data-review-turn-checks]")!;
  expect(box.hasAttribute("data-turn-check-all-ok")).toBe(false);
  const toggle = container.querySelector<HTMLButtonElement>('[data-turn-check-toggle="review"]')!;
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(toggle.textContent).toContain("turns.checklist.turnView.checksLabel 2");
  expect(toggle.querySelector("[data-turn-check-counts]")?.textContent).toContain("turns.checklist.ng 1");
  expect(toggle.querySelector("[data-turn-check-counts]")?.textContent).toContain("turns.checklist.unchecked 1");
  expect(toggle.querySelector("[data-turn-check-progress]")).not.toBeNull();

  // Collapsing still leaves NG and unchecked counts visible in the neutral header.
  toggle.click();
  await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("false"));
  expect(toggle.querySelector("[data-turn-check-counts]")?.textContent).toContain("turns.checklist.ng 1");
  expect(toggle.querySelector("[data-turn-check-counts]")?.textContent).toContain("turns.checklist.unchecked 1");
});

test("turns that checked nothing stay listed, with nothing to unfold", () => {
  const list = checklist([item("C1", "Middle turn check", [added(t(70)), sent("ok", t(80))])]);
  const turns = [boundary("T3", t(120), null, 3), boundary("T2", t(60), t(120), 2), boundary("T1", t(0), t(60), 1)];
  const { container } = render(wrap(<TurnCheckIndexList checklist={list} turns={turns} mode="overview" onSelectItem={() => {}} />));
  const rows = [...container.querySelectorAll<HTMLElement>("[data-turn-index-row]")];
  expect(rows.map(row => row.dataset.turnIndexRow)).toEqual(["T3", "T2", "T1"]);
  expect(rows.map(row => !!row.querySelector("[data-turn-accordion-toggle]"))).toEqual([false, true, false]);
  expect(rows.map(row => !!row.querySelector("[data-turn-check-empty]"))).toEqual([true, false, true]);
  expect(rows[0]!.textContent).toContain("turns.checklist.turnView.noReport");
  expect(rows[1]!.querySelector("[data-turn-accordion-toggle]")?.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector("[data-turn-check-row]")).toBeNull();
});

test("a turn whose checks were all set aside still says how long they took", () => {
  const setAside = { ...added(t(20)), kind: "excluded", detail: { reason: "r" } } as unknown as Event;
  const list = checklist([item("C1", "Set aside", [added(t(1)), { ...sent("ok", t(10)), tookMs: 300_000 } as Event, setAside])]);
  const { container } = render(wrap(<TurnCheckIndexList checklist={list} turns={[boundary("T1", t(0), t(60), 1)]} mode="overview" onSelectItem={() => {}} />));
  expect(container.querySelector("[data-turn-check-empty]")).not.toBeNull();
  expect(container.querySelector("[data-check-took]")).not.toBeNull();
});

test("the overview accordion resets opened turns when switching tasks", () => {
  const turnsA = [boundary("A1", t(0), null, 1)];
  const listA = checklist([item("C1", "Alpha", [added(t(5)), sent("ng", t(10))])]);
  const turnsB = [boundary("B2", t(60), null, 2), boundary("B1", t(0), t(60), 1)];
  const listB = checklist([
    item("C1", "Beta 1", [added(t(5)), sent("ok", t(10))]),
    item("C2", "Beta 2", [added(t(65)), sent("ng", t(70))]),
  ]);
  const { container, rerender } = render(wrap(
    <TurnCheckIndexList taskId="T1" checklist={null} turns={turnsA} mode="overview" onSelectItem={() => {}} />,
  ));
  expect(container.querySelector("[data-turn-check-index]")).toBeNull();
  rerender(wrap(
    <TurnCheckIndexList taskId="T1" checklist={listA} turns={turnsA} mode="overview" onSelectItem={() => {}} />,
  ));
  const a1Toggle = container.querySelector<HTMLButtonElement>('[data-turn-accordion-toggle="A1"]')!;
  expect(a1Toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(a1Toggle);
  expect(a1Toggle.getAttribute("aria-expanded")).toBe("true");
  rerender(wrap(
    <TurnCheckIndexList taskId="T2" checklist={listB} turns={turnsB} mode="overview" onSelectItem={() => {}} />,
  ));
  expect(container.querySelector<HTMLButtonElement>('[data-turn-accordion-toggle="B2"]')?.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector<HTMLButtonElement>('[data-turn-accordion-toggle="B1"]')?.getAttribute("aria-expanded")).toBe("false");
});

test("working turn checks respect a finite head.to when an earlier turn is still live", () => {
  const list = checklist([
    item("C1", "Earlier turn check", [added(t(5)), sent("ng", t(10))]),
    item("C2", "Next turn check", [added(t(65)), sent("ok", t(70))]),
  ]);
  const { container } = render(wrap(
    <ChecklistOf.Provider value={list}>
      <WorkingTurnChecks turnKey={turnKey} turnNumber={1} from={t(0)} to={t(60)} onSelectItem={() => {}} />
    </ChecklistOf.Provider>,
  ));
  expect(container.querySelector('[data-turn-check-row="C1"]')).not.toBeNull();
  expect(container.querySelector('[data-turn-check-row="C2"]')).toBeNull();
});

test("check rows render the model and effort label only when a sender is recorded for the standing verdict", () => {
  const list: TaskChecklistView = {
    ...checklist([
      item("C1", "Checked with sender", [added(t(5)), { ...sent("ok", t(10)), run: "R1" }]),
      item("C2", "Checked without sender", [added(t(5)), sent("ok", t(12))]),
      item("C3", "Unchecked item", [added(t(5))]),
    ]),
    senders: {
      R1: { role: "owner", agent: "claude", modelId: "fable", effort: "medium" },
    },
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(
    <QueryClientProvider client={queryClient}>
      {wrap(
        <ChecklistOf.Provider value={list}>
          <WorkingTurnChecks turnKey={turnKey} turnNumber={1} from={t(0)} onSelectItem={() => {}} />
        </ChecklistOf.Provider>,
      )}
    </QueryClientProvider>,
  );
  const c1Sender = container.querySelector('[data-turn-check-row="C1"] [data-turn-check-sender]');
  expect(c1Sender).not.toBeNull();
  expect(c1Sender?.getAttribute("aria-label")).toBe("fable(medium)");
  expect(container.querySelector('[data-turn-check-row="C2"] [data-turn-check-sender]')).toBeNull();
  expect(container.querySelector('[data-turn-check-row="C3"] [data-turn-check-sender]')).toBeNull();
});
