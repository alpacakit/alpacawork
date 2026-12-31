import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { startI18n } from "@alpacawork/i18n";
import type { TaskChecklistTimeline, TaskChecklistView } from "@alpacawork/contract";
import { commandRoute } from "@alpacawork/contract/command-path";
import { applyConnection, useConnection } from "@/data/connection";

const read = vi.hoisted(() => ({ timeline: vi.fn(), history: vi.fn() }));
vi.mock("@/data/queries", async original => ({ ...await original<object>(), useWorkspaceInfo: () => "root" }));
vi.mock("@/data/turns", async original => {
  const real = await original<typeof import("@/data/turns")>();
  return { ...real, turnResources: {
    checklist: (root: string, task: string, last: string) => ({ queryKey: ["history-checklist", root, task], queryFn: async () => ({ of: last, checklist: null }) }),
    checklistTimeline: (...key: Parameters<typeof real.turnResources.checklistTimeline>) =>
      ({ ...real.turnResources.checklistTimeline(...key), queryFn: read.timeline }),
  } };
});
import { CheckStage } from "@/features/reader/CheckStage";

beforeAll(async () => { document.documentElement.dataset.language = "ja"; await startI18n(); });
beforeEach(() => {
  applyConnection({ state: "live" });
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input, location.href);
    if (url.pathname === `/api/${commandRoute("deliverable/get")}` && url.searchParams.has("item")) {
      return Response.json(await read.history(Object.fromEntries(url.searchParams)));
    }
    return new Response(null, { status: 404 });
  });
});
afterEach(() => {
  cleanup();
  read.history.mockReset();
  read.timeline.mockReset();
  useConnection.setState(useConnection.getInitialState(), true);
  vi.unstubAllGlobals();
});

type Item = TaskChecklistView["groups"][number]["items"][number];
const pin = { version: 1, generation: 1 };
const item = (): Item => ({
  id: "C1", text: "Skill check", pass: "Pass condition text", how: "review", reason: "Reason text", path: null, source: { kind: "none" },
  ...pin, status: "ok", ngs: 1, events: [
    { seq: 1, item: 1, kind: "added", at: "2026-12-04T10:00:00Z", run: null, because: null, uncounted: null,
      detail: { pass: "p", how: "self", path: null, text: "Skill check", source: { kind: "none" } } },
    { seq: 2, item: 1, kind: "ng", at: "2026-12-04T10:03:00Z", run: "R1", because: null, uncounted: null, detail: { ...pin, receivedVersion: 1, receivedGeneration: 1, how: "self", via: "ng", note: "first note" } },
    { seq: 3, item: 1, kind: "ok", at: "2026-12-04T10:07:00Z", run: "R1", because: null, uncounted: null, detail: { ...pin, receivedVersion: 1, receivedGeneration: 1, how: "self", via: "ok", note: "second note" } },
  ],
} as unknown as Item);

const verdict = (seq: number, kind: "ok" | "ng", note: string, runId: string | null = "R1") => ({
  seq, kind, at: `2026-12-04T10:0${seq}:00Z`, run_id: runId, note, subjects: [], evidence: [], addressedBy: [],
});
const history = ({ at, status = "ok", latest = 3, runIds = {} }: {
  at?: number; status?: "ok" | "ng" | "unchecked"; latest?: number | null; runIds?: { ng?: string | null; ok?: string | null };
} = {}) => ({
  task: "T1", item: "C1", text: "Skill check",
  verdicts: [
    verdict(2, "ng", "first note", runIds.ng === undefined ? "R1" : runIds.ng),
    verdict(3, "ok", "second note", runIds.ok === undefined ? "R1" : runIds.ok),
  ],
  now: { status: latest === null ? "unchecked" : "ok", verdict: latest },
  // Reopened, it knows an event the checklist has not read yet.
  through: latest === null ? 4 : 3,
  asOf: at === undefined ? null : { status, verdict: status === "ok" ? 3 : status === "ng" ? 2 : null },
});

const entry = (id: string, at: string, skills: string[], endedAt = at) => ({ kind: "skill_read" as const, id, at, endedAt, run: "R1",
  actor: { role: "owner" as const, agent: "claude" }, skills, timeSource: "reported" as const, state: "done" as const });
const runContext = (id: string, extra: Partial<TaskChecklistTimeline["runs"][string]> = {}): TaskChecklistTimeline["runs"][string] => ({
  id, role: "owner", agent: "claude", modelId: "claude-opus-5-5", effort: "high",
  startedAt: "2026-12-04T10:00:00Z", endedAt: "2026-12-04T10:05:00Z", resumes: null, tokens: 1_200_000,
  conversation: { startedNew: false, compactions: 0 }, ...extra,
});
const timeline = (runs: TaskChecklistTimeline["runs"] = {}): TaskChecklistTimeline => ({
  task: "T1", item: "C1", runs,
  entries: [
    entry("before", "2026-12-04T10:02:00Z", ["alpacawork"]),
    entry("between", "2026-12-04T10:06:00Z", ["alpacawork-betterreport"]),
    entry("after", "2026-12-04T10:08:00Z", ["letmesketch"]),
  ],
} as TaskChecklistTimeline);

const renderStage = (
  targetSeq?: number,
  targetItem: Item = item(),
  client = new QueryClient(),
  presentation?: "pane" | "panel",
) => {
  const view = render(<QueryClientProvider client={client}>
    <CheckStage
      target={{ kind: "checklist", task: "T1", item: "C1", ...(targetSeq === undefined ? {} : { seq: targetSeq }) }}
      checklist={{ state: "ready", item: targetItem }}
      presentation={presentation}
    />
  </QueryClientProvider>);
  return view;
};

test("the check stage shows pass criteria, reason, method and the selected verdict's confirmed skills open from the start", async () => {
  read.timeline.mockResolvedValue(timeline());
  read.history.mockResolvedValue(history());
  const client = new QueryClient();
  const { container, rerender } = renderStage(undefined, item(), client);
  const stage = await waitFor(() => { const found = container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = (await within(stage).findByText("合格条件")).closest("[data-check-details]") as HTMLElement;
  expect(details).toBeTruthy();
  expect(within(details).queryByRole("button")).toBeNull();
  expect(details.textContent).toContain("Pass condition text");
  expect(details.textContent).toContain("Reason text");
  expect(details.textContent).toContain("別 AI によるレビュー");
  const latestSkills = await waitFor(() => within(details).getByText("AI が読んだスキル").parentElement!);
  expect(within(latestSkills).getAllByRole("listitem").map(row => row.textContent)).toEqual(["alpacawork", "alpacawork-betterreport"]);
  expect(within(stage).queryByRole("button", { name: "スキル" })).toBeNull();

  fireEvent.click(within(stage).getByRole("button", { name: /履歴/ }));
  const older = await within(stage).findByRole("button", { name: /1回目 NG/ });
  expect(older.textContent).not.toContain("FILE");
  fireEvent.click(older);
  read.history.mockResolvedValueOnce(history({ at: 2, status: "ng" }));
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1", seq: 2 }} checklist={{ state: "ready", item: item() }} />
  </QueryClientProvider>);
  await waitFor(() => expect(within(stage).getByText("first note")).toBeTruthy());
  const switchedDetails = (await within(stage).findByText("合格条件")).closest("[data-check-details]") as HTMLElement;
  const olderSkills = await waitFor(() => within(switchedDetails).getByText("AI が読んだスキル").parentElement!);
  expect(within(olderSkills).getAllByRole("listitem").map(row => row.textContent)).toEqual(["alpacawork"]);
  expect(switchedDetails.textContent).toContain("Pass condition text");
});

test("a check's detail is drawn with the deliverable looked at, never before it", async () => {
  read.timeline.mockResolvedValue(timeline());
  const seen = history();
  read.history.mockResolvedValue({ ...seen, verdicts: seen.verdicts.map(each => ({ ...each, subjects: [{ deliverable: "D1", name: "Screen", version: 1, preview: null }] })) });
  const frames: (() => void)[] = [], answered = window.fetch;
  vi.stubGlobal("fetch", (input: string) => new URL(input, location.href).searchParams.has("item") ? answered(input)
    : new Promise(answer => { frames.push(() => answer(new Response(null, { status: 404 }))); }));
  const { container } = renderStage(undefined, item(), new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  await waitFor(() => expect(frames.length).toBeGreaterThan(0));
  expect(container.querySelector("[data-check-details]")).toBeNull();
  await act(async () => { frames.forEach(answer => answer()); });
  await waitFor(() => expect(container.querySelector("[data-check-details]")).not.toBeNull());
});

test("the check stage shows the full pass condition under its heading when it matches a long item text", async () => {
  read.timeline.mockResolvedValue({ task: "T1", item: "C1", runs: {}, entries: [] } as TaskChecklistTimeline);
  read.history.mockResolvedValue(history());
  const longText = "Sample Cedar Supplies と Sample Maple Delivery の請求書番号と金額を元の伝票で確かめ、再発行された請求書かどうかと重複か別請求かの判断を、根拠となる伝票とともに最後まで書き残している";
  const same = { ...item(), text: longText, pass: longText };
  const { container } = renderStage(undefined, same);
  const stage = await waitFor(() => { const found = container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = (await within(stage).findByText("合格条件")).closest("[data-check-details]") as HTMLElement;
  expect(details.textContent).toContain(longText);
  expect(within(details).getByText(longText).className).toContain("whitespace-pre-wrap");
});

test("the check stage shows the verification instructions and command in its details", async () => {
  read.timeline.mockResolvedValue({ task: "T1", item: "C1", runs: {}, entries: [] } as TaskChecklistTimeline);
  read.history.mockResolvedValue(history());
  const howText = "Run from the web workspace";
  const command = "pnpm test:web";
  const { findByText } = renderStage(undefined, { ...item(), how: "test", howText, command });
  const details = (await findByText("合格条件")).closest<HTMLElement>("[data-check-details]")!;
  expect(within(details).getByText(howText)).toBeTruthy();
  expect(within(details).getByText(command)).toBeTruthy();
});

test("the check stage omits the skills row when no confirmed read is available but keeps the other details open", async () => {
  read.timeline.mockResolvedValue({ task: "T1", item: "C1", runs: {}, entries: [] } as TaskChecklistTimeline);
  read.history.mockResolvedValue(history());
  const { container } = renderStage();
  const stage = await waitFor(() => { const found = container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  await waitFor(() => expect(stage.textContent).toContain("Pass condition text"));
  expect(stage.textContent).toContain("Reason text");
  expect(stage.textContent).toContain("別 AI によるレビュー");
  expect(stage.querySelector("[data-check-skills]")).toBeNull();
});

// Read again for the new result, the Run's rows and the skills left the details and came back, pulling a column read
// at its end up as they went.
test("a new result leaves what the details show in place until what was done for it is read", async () => {
  read.timeline.mockResolvedValue(timeline({ R1: runContext("R1") }));
  read.history.mockResolvedValue(history());
  const client = new QueryClient();
  const { container, rerender } = renderStage(undefined, item(), client);
  await waitFor(() => expect(container.querySelector("[data-check-skills]")?.textContent).toContain("alpacawork-betterreport"));
  const rows = () => container.querySelectorAll("[data-check-details] dt").length;
  const shown = rows();

  // The result is read first, the item naming it next, and the item's Runs last.
  const grown = history();
  grown.verdicts.push(verdict(4, "ok", "third note", "R2"));
  grown.now.verdict = 4;
  read.history.mockResolvedValue(grown);
  await act(() => client.invalidateQueries({ predicate: query => query.queryKey[0] !== "history-checklist-timeline" }));
  await within(container).findByText("third note");
  expect(rows()).toBe(shown);

  let answer!: (data: TaskChecklistTimeline) => void;
  read.timeline.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  const next = item();
  next.events.push({ ...next.events.at(-1)!, seq: 4, run: "R2" });
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1" }} checklist={{ state: "ready", item: next }} />
  </QueryClientProvider>);
  await waitFor(() => expect(answer).toBeTypeOf("function"));
  expect(rows()).toBe(shown);
  await act(async () => { answer(timeline({ R1: runContext("R1"), R2: runContext("R2") })); });
  expect(rows()).toBe(shown);
});

test("the verdict and its check details appear together after switching history rows", async () => {
  read.timeline.mockResolvedValue(timeline());
  read.history.mockResolvedValue(history());
  const client = new QueryClient();
  const { container, rerender } = renderStage(undefined, item(), client);
  await waitFor(() => expect(container.querySelector("[data-check-skills]")?.textContent).toContain("alpacawork-betterreport"));

  let answerHistory!: (data: ReturnType<typeof history>) => void;
  read.history.mockImplementationOnce(() => new Promise(resolve => { answerHistory = resolve; }));
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1", seq: 2 }} checklist={{ state: "ready", item: item() }} />
  </QueryClientProvider>);
  await waitFor(() => expect(read.history).toHaveBeenCalledWith(expect.objectContaining({ at: "2" })));
  expect(within(container).queryByText("second note")).toBeNull();
  expect(within(container).queryByText("Pass condition text")).toBeNull();
  expect(container.querySelector('[data-skeleton="text"]')).not.toBeNull();
  answerHistory(history({ at: 2, status: "ng" }));
  await within(container).findByText("first note");
  expect(within(container).getByText("Pass condition text")).toBeTruthy();
  expect(container.querySelector("[data-check-skills]")?.textContent).toContain("alpacawork");
  expect(container.querySelector("[data-check-skills]")?.textContent).not.toContain("alpacawork-betterreport");
});

test("the check stage waits for the checklist before showing the verdict and its details", async () => {
  read.timeline.mockResolvedValue(timeline());
  let answerHistory!: (data: ReturnType<typeof history>) => void;
  read.history.mockImplementationOnce(() => new Promise(resolve => { answerHistory = resolve; }));
  const client = new QueryClient();
  const target = { kind: "checklist" as const, task: "T1", item: "C1" };
  const view = render(<QueryClientProvider client={client}>
    <CheckStage target={target} checklist={{ state: "pending" }} />
  </QueryClientProvider>);
  await waitFor(() => expect(answerHistory).toBeTypeOf("function"));
  await act(async () => { answerHistory(history()); });
  expect(view.container.querySelector('[data-skeleton="text"]')).not.toBeNull();
  expect(view.container.textContent).not.toContain("second note");
  expect(view.container.textContent).not.toContain("Pass condition text");

  const retry = vi.fn();
  view.rerender(<QueryClientProvider client={client}>
    <CheckStage target={target} checklist={{ state: "failed", error: new Error("unavailable"), retry }} />
  </QueryClientProvider>);
  fireEvent.click(await view.findByRole("button", { name: "再試行" }));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(view.container.textContent).not.toContain("second note");

  view.rerender(<QueryClientProvider client={client}>
    <CheckStage target={target} checklist={{ state: "ready", item: item() }} />
  </QueryClientProvider>);
  const stage = await waitFor(() => {
    const found = view.container.querySelector<HTMLElement>("[data-check-stage]");
    expect(found).toBeTruthy();
    return found!;
  });
  await within(stage).findByText("second note");
  expect(within(stage).getByText("Pass condition text")).toBeTruthy();
  expect(within(stage).getByText("合格条件")).toBeTruthy();
});

test("a check with no standing verdict shows no skill names even when its record has confirmed reads", async () => {
  read.timeline.mockResolvedValue(timeline());
  read.history.mockResolvedValue(history({ latest: null }));
  const { container } = renderStage();
  const stage = await waitFor(() => { const found = container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  await waitFor(() => expect(stage.textContent).toContain("Pass condition text"));
  expect(stage.querySelector("[data-check-skills]")).toBeNull();
  expect(stage.textContent).toContain("未確認");

  read.history.mockResolvedValueOnce(history({ at: 2, status: "unchecked" }));
  const reopened = renderStage(2);
  const second = await waitFor(() => { const found = reopened.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  await waitFor(() => expect(second.textContent).toContain("Pass condition text"));
  expect(second.querySelector("[data-check-skills]")).toBeNull();
  expect(second.textContent).toContain("その時点の状態");
});

test("a catalog check whose task project is not known yet is not shown as an ancestor project", async () => {
  read.timeline.mockResolvedValue({ task: "T1", item: "C1", runs: {}, entries: [] } as TaskChecklistTimeline);
  read.history.mockResolvedValue(history());
  const catalogItem = { ...item(), source: { kind: "catalog" as const, check: "K7", project: "P1", revision: 1, catalogRevision: 1 } };
  const { container } = render(<QueryClientProvider client={new QueryClient()}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1" }} checklist={{ state: "ready", item: catalogItem }} />
  </QueryClientProvider>);
  const stage = await waitFor(() => { const found = container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  await waitFor(() => expect(stage.textContent).toContain("Pass condition text"));
  expect(stage.querySelector("[data-check-registration]")).toBeNull();
  expect(stage.textContent).not.toContain("上位プロジェクト");
});

const detailValue = (details: HTMLElement, label: string) =>
  within(details).getByText(label).nextElementSibling as HTMLElement;

test("the check stage changes the work summary above the skills with the selected verdict", async () => {
  read.timeline.mockResolvedValue(timeline({
    R1: runContext("R1", { conversation: { startedNew: true, compactions: 2 } }),
    R2: runContext("R2", { agent: "codex", modelId: "gpt-6.2-sol", effort: "medium",
      startedAt: "2026-12-04T10:00:00Z", endedAt: "2026-12-04T10:12:00Z", tokens: 350_000,
      conversation: { startedNew: false, compactions: 1 } }),
  }));
  read.history.mockResolvedValue(history({ runIds: { ng: "R2", ok: "R1" } }));
  const client = new QueryClient();
  const { container, rerender } = renderStage(undefined, item(), client);
  const stage = await waitFor(() => { const found = container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = (await within(stage).findByText("合格条件")).closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details).getByText("AI が読んだスキル")).toBeTruthy());

  const labels = ["エージェント", "作業時間", "トークン", "会話"];
  const skills = within(details).getByText("AI が読んだスキル");
  for (const label of labels)
    expect(within(details).getByText(label).compareDocumentPosition(skills) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const agent = detailValue(details, "エージェント");
  expect(agent.querySelector("[data-agent-mark]")).toBeTruthy();
  expect(agent.textContent).toBe("claude-opus-5-5(high)");
  expect(agent.querySelector("[data-agent-effort]")?.textContent).toBe("(high)");
  expect(detailValue(details, "作業時間").textContent).toBe("5分確認以外も含む");
  expect(detailValue(details, "トークン").textContent).toBe("1.2M");
  expect(within(detailValue(details, "会話")).getByText("新しい会話で引き継ぎ")).toBeTruthy();
  expect(within(detailValue(details, "会話")).getByText("会話の圧縮2回")).toBeTruthy();

  fireEvent.click(within(stage).getByRole("button", { name: /履歴/ }));
  const older = await within(stage).findByRole("button", { name: /1回目 NG/ });
  fireEvent.click(older);
  read.history.mockResolvedValueOnce(history({ at: 2, status: "ng", runIds: { ng: "R2", ok: "R1" } }));
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1", seq: 2 }} checklist={{ state: "ready", item: item() }} />
  </QueryClientProvider>);
  await waitFor(() => expect(within(stage).getByText("first note")).toBeTruthy());
  const switchedDetails = (await within(stage).findByText("合格条件")).closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(detailValue(switchedDetails, "エージェント").textContent).toBe("gpt-6.2-sol(medium)"));
  expect(detailValue(switchedDetails, "作業時間").textContent).toBe("12分確認以外も含む");
  expect(detailValue(switchedDetails, "トークン").textContent).toBe("350k");
  expect(detailValue(switchedDetails, "会話").textContent).toBe("会話の圧縮1回");
});

test("a running confirming Run shows working time and tokens as working, and an unrecorded model, effort and tokens as History does", async () => {
  read.timeline.mockResolvedValue(timeline({ R1: runContext("R1", { endedAt: null, tokens: null }) }));
  read.history.mockResolvedValue(history());
  const first = renderStage();
  const stage = await waitFor(() => { const found = first.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = (await within(stage).findByText("合格条件")).closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details).getByText("エージェント")).toBeTruthy());
  expect(detailValue(details, "作業時間").textContent).toBe("作業中");
  expect(detailValue(details, "トークン").textContent).toBe("作業中");
  expect(detailValue(details, "会話").textContent).toBe("作業中");
  first.unmount();

  read.timeline.mockResolvedValue(timeline({ R1: runContext("R1", { modelId: null, effort: null, tokens: null, conversation: null }) }));
  read.history.mockResolvedValue(history());
  const second = renderStage();
  const stage2 = await waitFor(() => { const found = second.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details2 = (await within(stage2).findByText("合格条件")).closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details2).getByText("エージェント")).toBeTruthy());
  expect(detailValue(details2, "エージェント").textContent).toBe("claude(不明)");
  expect(detailValue(details2, "作業時間").textContent).toBe("5分確認以外も含む");
  expect(detailValue(details2, "トークン").textContent).toBe("記録なし");
  expect(detailValue(details2, "会話").textContent).toBe("記録なし");
});

test("a result with no confirming Run shows none of the Run rows", async () => {
  read.timeline.mockResolvedValue(timeline({ R1: runContext("R1") }));
  read.history.mockResolvedValue(history({ runIds: { ng: null, ok: null } }));
  const first = renderStage();
  const stage = await waitFor(() => { const found = first.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = (await within(stage).findByText("合格条件")).closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details).getByText("AI が読んだスキル")).toBeTruthy());
  for (const label of ["エージェント", "作業時間", "トークン", "会話"])
    expect(within(details).queryByText(label)).toBeNull();
  first.unmount();

  read.history.mockResolvedValue(history({ runIds: { ng: "R9", ok: "R9" } }));
  const second = renderStage();
  const stage2 = await waitFor(() => { const found = second.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details2 = (await within(stage2).findByText("合格条件")).closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details2).getByText("AI が読んだスキル")).toBeTruthy());
  for (const label of ["エージェント", "作業時間", "トークン", "会話"])
    expect(within(details2).queryByText(label)).toBeNull();
});

test("while the confirming Run is at work the check stage reads the timeline again until the Run has ended", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    read.timeline.mockResolvedValueOnce(timeline({ R1: runContext("R1", { endedAt: null, tokens: null }) }));
    read.timeline.mockResolvedValueOnce(timeline({ R1: runContext("R1", { endedAt: null, tokens: null }) }));
    read.timeline.mockResolvedValue(timeline({ R1: runContext("R1") }));
    read.history.mockResolvedValue(history());
    const { container } = renderStage();
    const stage = await waitFor(() => { const found = container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
    const details = (await within(stage).findByText("合格条件")).closest("[data-check-details]") as HTMLElement;
    await waitFor(() => expect(detailValue(details, "作業時間").textContent).toBe("作業中"));

    await vi.advanceTimersByTimeAsync(30_000);
    await waitFor(() => expect(read.timeline).toHaveBeenCalledTimes(2));
    expect(detailValue(details, "トークン").textContent).toBe("作業中");
    await vi.advanceTimersByTimeAsync(30_000);
    await waitFor(() => expect(detailValue(details, "作業時間").textContent).toBe("5分確認以外も含む"));
    expect(detailValue(details, "トークン").textContent).toBe("1.2M");
    expect(detailValue(details, "会話").textContent).toBe("引き継ぎ・圧縮なし");

    await vi.advanceTimersByTimeAsync(90_000);
    expect(read.timeline).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

test("the check stage says when the confirming Run's timeline could not be read and offers retry", async () => {
  read.timeline.mockRejectedValueOnce(new Error("unavailable"));
  read.history.mockResolvedValue(history());
  const { container } = renderStage();
  const stage = await waitFor(() => { const found = container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = (await within(stage).findByText("合格条件")).closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details).getByText("経緯の補足記録を読み込めませんでした（チェック結果はそのまま表示しています）")).toBeTruthy());
  for (const label of ["エージェント", "作業時間", "トークン"])
    expect(within(details).queryByText(label)).toBeNull();
  const retry = within(details).getByRole("button", { name: "再試行" });
  read.timeline.mockResolvedValueOnce(timeline({ R1: runContext("R1") }));
  fireEvent.click(retry);
  await waitFor(() => expect(detailValue(details, "作業時間").textContent).toBe("5分確認以外も含む"));
  expect(read.timeline).toHaveBeenCalledTimes(2);
});

test("in panel presentation the check stage omits the header when there is no history and keeps only the history toggle when history exists", async () => {
  read.timeline.mockResolvedValue({ task: "T1", item: "C1", runs: {}, entries: [] } as TaskChecklistTimeline);
  read.history.mockResolvedValue({
    task: "T1", item: "C1", text: "Single check", verdicts: [verdict(2, "ok", "looks good")],
    now: { status: "ok", verdict: 2 }, through: 2, asOf: null,
  });
  const single = renderStage(undefined, item(), new QueryClient(), "panel");
  const singleStage = await waitFor(() => { const found = single.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  await within(singleStage).findByText("合格条件");
  expect(singleStage.querySelector("[data-check-header]")).toBeNull();
  expect(singleStage.querySelector("h2")).toBeNull();
  single.unmount();

  read.history.mockResolvedValue(history());
  const multi = renderStage(undefined, item(), new QueryClient(), "panel");
  const multiStage = await waitFor(() => { const found = multi.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  expect(multiStage.querySelector("h2")).toBeNull();
  await within(multiStage).findByRole("button", { name: /履歴/ });
  const panelHeader = multiStage.querySelector<HTMLElement>("[data-check-header]");
  expect(panelHeader).toBeTruthy();
  expect(within(panelHeader!).getByRole("button", { name: /履歴/ })).toBeTruthy();
});
