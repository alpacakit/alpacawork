import { afterEach, beforeAll, expect, onTestFinished, test } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { ReportFeed } from "../src/features/reader/ReportFeed";
import { closedSaysAll, type HistoryRow } from "../src/domain/history-rows";
import { useViewStore } from "../src/state/view-store";
import { dto, historyFixture, screenData, TestWorkspace, tree } from "./fixtures";

beforeAll(() => startI18n());
afterEach(cleanup);

type Fit = { wordsFit?: (box: HTMLElement) => boolean; measureWords: () => void; wordsWatched: () => HTMLElement[] };
/** Which clamped words fit their two lines (tests/setup.ts): jsdom lays nothing out, so a test says it. */
function fitting(fit: (words: string) => boolean) {
  (globalThis as unknown as Fit).wordsFit = box => fit(box.textContent ?? "");
  onTestFinished(() => { delete (globalThis as unknown as Fit).wordsFit; });
}
async function feed(events: Parameters<typeof historyFixture>[0]) {
  const was = i18n.language;
  await i18n.changeLanguage("en");
  onTestFinished(async () => { await i18n.changeLanguage(was); useViewStore.setState(useViewStore.getInitialState()); });
  const data = screenData(tree({ tasks: [dto()], history: { T1: historyFixture(events) } }));
  render(<TestWorkspace data={data}><ReportFeed task={data.tasks[0]!} people={data.people} onFollow={() => {}} /></TestWorkspace>);
  await waitFor(() => expect(document.querySelector("li.history-row")).not.toBeNull());
  const row = (key: string) => document.querySelector<HTMLElement>(`li[data-report-key="${key}"], li[data-reply-of="${key}"]`)!;
  return { row, toggle: (key: string) => row(key).querySelector<HTMLButtonElement>("button[aria-expanded]") };
}
const LONG = "These words run on past the second line of the row they are said on. ".repeat(6).trim();
/** The text colour an element is drawn in: its own colour class, or the nearest one it takes from above. */
const colourOf = (element: Element | null) => {
  for (let at = element; at; at = at.parentElement) {
    const colour = /(?:^| )(text-(?:ink|muted|soft|aside|row-words))(?: |$)/.exec(at.getAttribute("class") ?? "")?.[1];
    if (colour) return colour;
  }
  return null;
};

test("a row whose closed words are all it has to show does not open: no toggle, no chevron, the same head, and a press does nothing", async () => {
  fitting(() => true);
  const { row, toggle } = await feed([
    { id: "E2", kind: "report", at: "2026-09-24T12:00:00Z", title: "A report with a body", summary: "Its body says more." },
    { id: "D1", kind: "dialogue", at: "2026-09-24T11:00:00Z", title: "Use the second one." },
    { id: "E1", kind: "report", at: "2026-09-24T10:00:00Z", title: "A report that is its title alone" }]);
  for (const key of ["dialogue:T1:D1", "log:T1:E1"]) {
    const head = row(key).querySelector<HTMLElement>("[data-row-whole]")!;
    expect(toggle(key)).toBeNull();
    expect(head.tagName).toBe("DIV");
    expect(head.hasAttribute("aria-expanded")).toBe(false);
    // The head keeps its place and its height: the same box as a row that opens, the ⌄'s room kept unseen.
    expect(head.className).toBe(toggle("log:T1:E2")!.className.replace(/ after:\S+.*$/, ""));
    expect(head.querySelector("[data-row-chevron]")?.className).toContain("invisible");
    expect(row(key).querySelector("[data-record-head] [data-row-words]")?.className).toContain("line-clamp-2");
    fireEvent.click(head);
    expect(row(key).querySelector("[data-report-card-open]")).toBeNull();
    expect(row(key).querySelector("[data-disclosure-body]")?.getAttribute("data-open")).toBe("false");
    // Its ground is the record's, as every row's: your own rows on your ground, framed turn cards on theirs.
    // Band hover is owned by [data-record-head] when a toggle button is present, not the outer card.
    const record = row(key).querySelector<HTMLElement>("[data-record]")!;
    expect(record.className).toContain(record.dataset.yours ? "bg-you-ground" : "bg-history-turn-ground");
    expect(record.className).toContain(record.dataset.yours ? "data-lit:bg-you-hover" : "data-lit:bg-history-turn-hover");
    expect(record.className).not.toMatch(/hover:bg-(?:you|history-turn)-hover/);
  }
  expect(useViewStore.getState().event).toBeNull();
  // A report with a body opens whatever its title's length.
  expect(toggle("log:T1:E2")).not.toBeNull();
  expect(row("log:T1:E2").querySelector("[data-row-chevron]")?.className).not.toContain("invisible");
});

test("opening and closing a report keeps its title visible in place while the body unfolds", async () => {
  const title = "The catalog is ready";
  const { row, toggle } = await feed([
    { id: "E2", kind: "report", at: "2026-09-24T12:00:00Z", title: "Later report", summary: "Another body." },
    { id: "E1", kind: "report", at: "2026-09-24T10:00:00Z", title, summary: "All entries were checked." }]);
  const key = "log:T1:E1", button = toggle(key)!;
  const heading = row(key).querySelector("[data-row-words]")!;
  const range = document.createRange();
  range.selectNodeContents(heading);
  for (const expanded of ["true", "false"]) {
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe(expanded);
    // A reading position in the title must survive both turns, even if another copy would say the same words.
    expect(range.toString()).toBe(title);
    expect(heading.closest('[aria-hidden="true"]')).toBeNull();
  }
});

test("the same row opens while its words are cut at the width it is drawn in", async () => {
  fitting(words => words !== LONG);
  const { row, toggle } = await feed([
    { id: "D2", kind: "dialogue", at: "2026-09-24T11:00:00Z", title: LONG },
    { id: "D1", kind: "dialogue", at: "2026-09-24T10:00:00Z", title: "Use the second one." }]);
  expect(toggle("dialogue:T1:D1")).toBeNull();
  const long = toggle("dialogue:T1:D2")!;
  expect(long.getAttribute("aria-expanded")).toBe("false");
  expect(row("dialogue:T1:D2").querySelector("[data-row-chevron]")?.className).not.toContain("invisible");
  fireEvent.click(long);
  expect(long.getAttribute("aria-expanded")).toBe("true");
  expect(row("dialogue:T1:D2").querySelector("[data-row-said-words]")?.textContent).toBe(LONG);
  // Opened, your words are read in the ink every opened row's body takes, not a step lighter than they were closed.
  expect(colourOf(row("dialogue:T1:D2").querySelector("[data-row-said-words]"))).toBe("text-ink");
});

test("a row is measured on after it was told to fit: in a narrower column its words are cut, the chevron comes back and it opens; wider again, it stops opening", async () => {
  let narrow = false;
  fitting(() => !narrow);
  const { row, toggle } = await feed([{ id: "D1", kind: "dialogue", at: "2026-09-24T10:00:00Z", title: LONG }]);
  const key = "dialogue:T1:D1", measure = () => act(() => (globalThis as unknown as Fit).measureWords());
  const watched = () => (globalThis as unknown as Fit).wordsWatched();
  expect(toggle(key)).toBeNull();
  // The words drawn now are the ones watched: the head is no button, and they live directly under [data-record-head].
  expect(watched()).toEqual([row(key).querySelector("[data-record-head] [data-row-words]")]);
  narrow = true; measure();
  expect(toggle(key)?.getAttribute("aria-expanded")).toBe("false");
  expect(row(key).querySelector("[data-row-whole]")).toBeNull();
  expect(row(key).querySelector("[data-row-chevron]")?.className).not.toContain("invisible");
  expect(watched()).toEqual([row(key).querySelector("[data-record-head] [data-row-words]")]);
  fireEvent.click(toggle(key)!);
  expect(toggle(key)!.getAttribute("aria-expanded")).toBe("true");
  expect(row(key).querySelector("[data-row-said-words]")?.textContent).toBe(LONG);
  // Open, nothing is clamped, so nothing is measured; closed again and wider, it fits and stops opening.
  expect(watched()).toEqual([]);
  fireEvent.click(toggle(key)!);
  await waitFor(() => expect(watched()).toHaveLength(1));
  expect(toggle(key)).not.toBeNull();
  narrow = false; measure();
  expect(toggle(key)).toBeNull();
  expect(row(key).querySelector("[data-row-whole] [data-row-chevron]")?.className).toContain("invisible");
  expect(watched()).toEqual([row(key).querySelector("[data-record-head] [data-row-words]")]);
  // And back once more: the answer is never the last one.
  narrow = true; measure();
  expect(toggle(key)).not.toBeNull();
});

test("what only stands open makes a short row open: a body, line breaks, a reply drawn as more than its words, where it leads", async () => {
  fitting(() => true);
  const { toggle } = await feed([
    { id: "D4", kind: "dialogue", at: "2026-09-24T14:00:00Z", title: "Is it done?", summary: "Yes, T7 has it: see **the report**." },
    { id: "D3", kind: "dialogue", at: "2026-09-24T13:00:00Z", title: "Is it done?", summary: "Yes." },
    { id: "D2", kind: "dialogue", at: "2026-09-24T12:00:00Z", title: "First this.\nThen that." },
    { id: "Q1", kind: "request", at: "2026-09-24T11:00:00Z", by: "human", title: "Sort the list", summary: "Sort the list" },
    { id: "Q0", kind: "request", at: "2026-09-24T10:00:00Z", by: "human", title: "Sort the list", summary: "Sort the list\n\nBy date, newest first." }]);
  // A reply that is one plain line is said whole on its row; one with a Task's number or Markdown is drawn as more.
  expect(toggle("dialogue:T1:D3")).toBeNull();
  expect(document.querySelector('li[data-report-key="dialogue:T1:D3"] button[aria-expanded]')).toBeNull();
  expect(toggle("dialogue:T1:D4")).not.toBeNull();
  // Words whose line breaks the closed row ran together are read whole only open.
  expect(toggle("dialogue:T1:D2")).not.toBeNull();
  // An instruction that is one plain line says it all; one with more under its first line opens.
  expect(toggle("request:Q1")).toBeNull();
  expect(toggle("request:Q0")).not.toBeNull();
});

test("a row with nothing more, named by an address, stays as it is: no open state", async () => {
  fitting(() => true);
  useViewStore.setState({ event: "log:T1:E1" });
  const { row, toggle } = await feed([
    { id: "E2", kind: "report", at: "2026-09-24T12:00:00Z", title: "A report with a body", summary: "Its body says more." },
    { id: "E1", kind: "report", at: "2026-09-24T10:00:00Z", title: "A report that is its title alone" }]);
  await waitFor(() => expect(toggle("log:T1:E2")?.getAttribute("aria-expanded")).toBe("true"));
  expect(toggle("log:T1:E1")).toBeNull();
  expect(row("log:T1:E1").querySelector("[data-report-card-open]")).toBeNull();
  expect(row("log:T1:E1").querySelector("[data-record-head] [data-row-words]")?.className).toContain("line-clamp-2");
});

test("the rule for nothing more: only words that are the whole record, with nothing else to stand open", () => {
  const row = (report: Record<string, unknown>, rest: Partial<HistoryRow> = {}) => ({ key: "k", older: [], sameTitle: false, outcome: null, flow: {}, name: {},
    ...rest, report: { key: "k", kind: "report", text: "", description: null, taskId: "T1", ...report } }) as unknown as HistoryRow;
  // No body: the open row is the same words.
  expect(closedSaysAll(row({ text: "Title alone" }), "Title alone", false)).toBe(true);
  expect(closedSaysAll(row({ kind: "error", text: "exit" }), "The run failed", false)).toBe(true);
  // A body is more, unless the closed words are that body whole and it is one plain line.
  expect(closedSaysAll(row({ text: "Title", description: "A body." }), "Title", false)).toBe(false);
  expect(closedSaysAll(row({ kind: "request", text: "Do it", description: "Do it" }), "Do it", false)).toBe(true);
  expect(closedSaysAll(row({ kind: "request", text: "Do it", description: "Do it\n\nAnd this." }), "Do it", false)).toBe(false);
  for (const drawn of ["See [the file](a.md)", "Ask T12 first", "Run `pnpm test`", "https://example.com", "It is **done**", "/tmp/out.png"])
    expect(closedSaysAll(row({ kind: "dialogue", description: drawn }), drawn, false)).toBe(false);
  // Your words: whole on one line, also behind the address of the Task they were sent to; not with line breaks.
  expect(closedSaysAll(row({ kind: "dialogue", text: "Both" }), "Both", false)).toBe(true);
  expect(closedSaysAll(row({ kind: "dialogue", text: "T1（The open task） Both" }), "Both", false)).toBe(true);
  expect(closedSaysAll(row({ kind: "dialogue", text: "One\nTwo" }), "One Two", false)).toBe(false);
  // What only stands open.
  expect(closedSaysAll(row({ text: "Title alone" }), "Title alone", true)).toBe(false);
  expect(closedSaysAll(row({ text: "Title alone" }, { sameTitle: true }), "Same as before", false)).toBe(false);
  expect(closedSaysAll(row({ text: "Title alone" }, { older: [{}] as never }), "Title alone", false)).toBe(false);
  expect(closedSaysAll(row({ kind: "answer", text: "Yes" }, { asks: "Which one?" }), "Yes", false)).toBe(false);
  expect(closedSaysAll(row({ text: "Title alone", question: "Q1" }), "Title alone", false)).toBe(false);
  expect(closedSaysAll(row({ kind: "answer", text: "Yes", answerFiles: { requestId: "r", files: [{ state: "ready", href: "a.png", name: "a.png", size: 1 }] } }), "Yes", false)).toBe(false);
  expect(closedSaysAll(row({ kind: "answer", text: "Yes", answerFiles: { requestId: "r", files: [] } }), "Yes", false)).toBe(true);
  expect(closedSaysAll(row({ text: "Title alone", note: { title: "Note", description: "Why." } }), "Note", false)).toBe(false);
  expect(closedSaysAll(row({ kind: "error", text: "exit", causes: [{ id: "c", taskId: "T2", at: "", title: "" }] }), "The run failed", false)).toBe(false);
});
