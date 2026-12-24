import { afterEach, expect, test } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TaskChecklistView } from "@alpacawork/contract";
import { checkFolders } from "@/features/reader/turns/Checklist";
import { PastTurnCheckFooter, QuestionTurnChecks, TurnCheckList } from "@/features/reader/turns/TurnChecks";
import { turnChecks } from "@/features/reader/turns/turn-checks";
import { FeedChosenContext, FeedChosenStore, FeedTurnKey } from "@/features/reader/feed-chosen";
import { FeedWords, Today } from "@/features/reader/feed-context";

afterEach(() => { cleanup(); });

type Item = TaskChecklistView["groups"][number]["items"][number];
type Status = Item["status"];
const words = ((key: string, values?: { n?: number }) => values?.n === undefined ? key : `${key} ${values.n}`) as never;
const pin = { version: 1, generation: 1 };
const added = (at: string) => ({ seq: 0, item: 1, at, run: null, because: null, uncounted: null, kind: "added" as const,
  detail: { pass: "p", how: "self" as const, path: null, text: "t", source: { kind: "none" as const } } });
const sent = (seq: number, kind: "ok" | "ng", at: string) => ({ seq, item: 1, at, run: null, because: null, uncounted: null, kind,
  detail: { ...pin, receivedVersion: 1, receivedGeneration: 1, how: "self" as const, via: kind, note: `${kind} said at ${at}` } });
const item = (id: string, status: Status, events: unknown[] = [added("2026-12-04T09:00:00Z")]): Item => ({ id, text: id, pass: id, how: "self", path: null,
  source: { kind: "none" }, ...pin, status, ngs: events.filter(each => (each as { kind: string }).kind === "ng").length, events } as unknown as Item);
const summary = (items: Item[]) => Object.fromEntries((["unchecked", "ok", "ng", "excluded"] as const).map(status =>
  [status, items.filter(each => each.status === status).length])) as TaskChecklistView["summary"];
const group = (path: string, items: Item[]) => ({ path, summary: summary(items), items });
const ui = (children: React.ReactNode) => <QueryClientProvider client={new QueryClient()}>
  <FeedWords.Provider value={{ reader: words, ui: words, people: words, locale: "en" }}>
    <Today.Provider value={0}>
      <FeedChosenContext.Provider value={new FeedChosenStore("T1")}>
        <FeedTurnKey.Provider value="turn:test">{children}</FeedTurnKey.Provider>
      </FeedChosenContext.Provider>
    </Today.Provider>
  </FeedWords.Provider>
</QueryClientProvider>;

test("the checklist lists NG items, then unchecked ones, within each group, and the groups with open items first", () => {
  const settled = group("Settled", [item("settledOk", "ok"), item("settledOut", "excluded")]);
  const open = group("Open", [item("openOk", "ok"), item("openOut", "excluded"), item("openUnchecked", "unchecked"), item("openNg", "ng")]);
  const all = [...settled.items, ...open.items];
  const folders = checkFolders({ summary: summary(all), senders: {}, groups: [settled, open] }, each => ({ item: each, status: each.status }));
  expect(folders.flatMap(folder => folder.rows.map(row => row.item.id)))
    .toEqual(["openNg", "openUnchecked", "openOk", "openOut", "settledOk", "settledOut"]);
});

// The request was asked at 10:00 and ended at 11:00; the check was sent back in it, and again after it.
const from = "2026-12-04T10:00:00Z", to = "2026-12-04T11:00:00Z";
const sentBack = item("sentBack", "ng", [added("2026-12-04T09:00:00Z"), sent(1, "ng", "2026-12-04T10:10:00Z"), sent(2, "ng", "2026-12-04T11:30:00Z")]);
const passed = item("passed", "ok", [added("2026-12-04T09:00:00Z"), sent(3, "ok", "2026-12-04T10:20:00Z")]);
const kept = item("kept", "ok", [added("2026-12-04T09:00:00Z"), sent(4, "ok", "2026-12-04T09:30:00Z")]);
const waiting = item("waiting", "ok", [added("2026-12-04T09:00:00Z"), sent(5, "ok", "2026-12-04T11:20:00Z")]);

test("a turn lists targets before added checks, tags transitions, and selects a check when its row is pressed", () => {
  const items = [
    item("fixed", "ok", [added("2026-12-04T09:00:00Z"), sent(1, "ng", "2026-12-04T10:10:00Z"), sent(2, "ok", "2026-12-04T10:50:00Z")]),
    item("retried", "ok", [added("2026-12-04T09:00:00Z"), sent(3, "ng", "2026-12-04T10:05:00Z"), sent(4, "ng", "2026-12-04T10:10:00Z"), sent(5, "ok", "2026-12-04T10:40:00Z")]),
    item("reopened", "ng", [added("2026-12-04T09:00:00Z"), sent(6, "ok", "2026-12-04T09:30:00Z"), { ...pin, kind: "reopened", seq: 7, item: 1,
      at: "2026-12-04T10:05:00Z", run: null, because: null, uncounted: null, detail: pin }, sent(8, "ng", "2026-12-04T10:20:00Z")]),
    item("added", "ok", [{ ...added("2026-12-04T10:10:00Z"), seq: 9 }, { ...sent(10, "ok", "2026-12-04T10:30:00Z") }]),
    kept,
  ];
  const list = { summary: summary(items), senders: {}, groups: [group("Screen", items)] };
  const checks = turnChecks(list, { from, to, inclusive: true })!;
  const selected: string[] = [];
  const { container } = render(ui(<TurnCheckList checks={checks} cap={6} onSelectItem={id => selected.push(id)} />));
  const text = container.textContent!;
  expect(text).toContain("turns.checklist.turnView.targetSection 3");
  expect(text).toContain("turns.checklist.turnView.addedSection 1");
  const rows = [...container.querySelectorAll<HTMLButtonElement>("[data-turn-check-row]")];
  expect(rows.map(row => row.dataset.turnCheckRow)).toEqual(["reopened", "fixed", "retried", "added"]);
  expect(container.querySelector('[data-turn-check-row="retried"] [data-turn-check-tag="ok"]')?.textContent).toBe("turns.checklist.turnView.tagNgTimesOk 2");
  expect(container.querySelector('[data-turn-check-row="fixed"] [data-turn-check-tag="ok"]')?.textContent).toBe("turns.checklist.turnView.tagNgOk");
  expect(container.querySelector('[data-turn-check-row="reopened"] [data-turn-check-tag="recheck"]')?.textContent).toBe("turns.checklist.turnView.tagRecheck");
  container.querySelector<HTMLButtonElement>('[data-turn-check-row="retried"]')!.click();
  expect(selected).toEqual(["retried"]);
});

test("a question's checks stay folded until pressed, and a turn with no active checks draws a static empty footer", async () => {
  const items = [passed, kept, waiting, sentBack];
  const list = { summary: summary(items), senders: {}, groups: [group("Screen", items)] };
  const checks = turnChecks(list, { from, to, inclusive: true });
  const { container, unmount } = render(ui(<QuestionTurnChecks checks={checks} onSelectItem={() => {}} />));
  const toggle = container.querySelector<HTMLButtonElement>("[data-turn-check-toggle]")!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector("[data-turn-check-row]")).toBeNull();
  toggle.click();
  await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
  expect([...container.querySelectorAll<HTMLElement>("[data-turn-check-row]")].map(row => row.dataset.turnCheckRow))
    .toEqual(["sentBack", "waiting", "passed"]);
  unmount();

  const onlyKept = { summary: summary([kept]), senders: {}, groups: [group("Screen", [kept])] };
  const emptyChecks = turnChecks(onlyKept, { from, to, inclusive: true });
  expect(emptyChecks.total).toBe(0);
  const empty = render(ui(<PastTurnCheckFooter checks={emptyChecks} turnNumber={1} onSelectItem={() => {}} />));
  expect(empty.container.querySelector("[data-turn-check-footer]")).not.toBeNull();
  expect(empty.container.querySelector('[data-turn-check-static="past"]')).not.toBeNull();
  expect(empty.container.querySelector("[data-turn-check-empty]")?.textContent).toBe("turns.checklist.turnView.noneInTurn");
  expect(empty.container.querySelector("[data-turn-check-toggle]")).toBeNull();
});

test("a past turn's checks footer expands beside the record and selects a check from its list", async () => {
  const items = [passed, kept];
  const list = { summary: summary(items), senders: {}, groups: [group("Screen", items)] };
  const checks = turnChecks(list, { from, to, inclusive: true })!;
  const selected: string[] = [];
  const { container } = render(ui(<PastTurnCheckFooter checks={checks} turnNumber={2} onSelectItem={id => selected.push(id)} />));
  const toggle = container.querySelector<HTMLButtonElement>("[data-turn-check-toggle]")!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(container.textContent).toContain("turns.checklist.turnView.turnLabel");
  toggle.click();
  await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
  const row = container.querySelector<HTMLButtonElement>('[data-turn-check-row="passed"]')!;
  row.click();
  expect(selected).toEqual(["passed"]);
});
