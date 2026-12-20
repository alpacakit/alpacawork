import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { startI18n } from "@alpacawork/i18n";
import type { TaskChecklistTimeline, TaskChecklistView } from "@alpacawork/contract";
import { commandRoute } from "@alpacawork/contract/command-path";
import { applyConnection, useConnection } from "@/data/connection";

const read = vi.hoisted(() => ({ timeline: vi.fn(), history: vi.fn() }));
vi.mock("@/data/queries", async original => ({ ...await original<object>(), useWorkspaceInfo: () => "root" }));
vi.mock("@/data/turns", async original => ({ ...await original<object>(), turnResources: {
  checklist: (root: string, task: string, last: string) => ({ queryKey: ["history-checklist", root, task], queryFn: async () => ({ of: last, checklist: null }) }),
  checklistTimeline: (_root: string, task: string, item: string, seq: number) => ({ queryKey: ["timeline", task, item, seq], queryFn: read.timeline, retry: false }),
} }));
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
    entry("between", "2026-12-04T10:06:00Z", ["askmeclearly"]),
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
      checklistItem={targetItem}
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
  const details = within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  expect(details).toBeTruthy();
  expect(within(details).queryByRole("button")).toBeNull();
  expect(details.textContent).toContain("Pass condition text");
  expect(details.textContent).toContain("Reason text");
  expect(details.textContent).toContain("別 AI によるレビュー");
  const latestSkills = await waitFor(() => within(details).getByText("AI が読んだスキル").parentElement!);
  expect(within(latestSkills).getAllByRole("listitem").map(row => row.textContent)).toEqual(["alpacawork", "askmeclearly"]);
  expect(within(stage).queryByRole("button", { name: "スキル" })).toBeNull();

  fireEvent.click(within(stage).getByRole("button", { name: /履歴/ }));
  const older = await within(stage).findByRole("button", { name: /1回目 NG/ });
  fireEvent.click(older);
  read.history.mockResolvedValueOnce(history({ at: 2, status: "ng" }));
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1", seq: 2 }} checklistItem={item()} />
  </QueryClientProvider>);
  await waitFor(() => expect(within(stage).getByText("first note")).toBeTruthy());
  const switchedDetails = within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  const olderSkills = await waitFor(() => within(switchedDetails).getByText("AI が読んだスキル").parentElement!);
  expect(within(olderSkills).getAllByRole("listitem").map(row => row.textContent)).toEqual(["alpacawork"]);
  expect(switchedDetails.textContent).toContain("Pass condition text");
});

test("the check stage shows the full pass condition under its heading when it matches a long item text", async () => {
  read.timeline.mockResolvedValue({ task: "T1", item: "C1", runs: {}, entries: [] } as TaskChecklistTimeline);
  read.history.mockResolvedValue(history());
  const longText = "Sample Cedar Supplies と Sample Maple Delivery の請求書番号と金額を元の伝票で確かめ、再発行された請求書かどうかと重複か別請求かの判断を、根拠となる伝票とともに最後まで書き残している";
  const same = { ...item(), text: longText, pass: longText };
  const { container } = renderStage(undefined, same);
  const stage = await waitFor(() => { const found = container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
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

test("while another verdict of the same check is read, the previous verdict's skill names do not remain", async () => {
  read.timeline.mockResolvedValue(timeline());
  read.history.mockResolvedValue(history());
  const client = new QueryClient();
  const { container, rerender } = renderStage(undefined, item(), client);
  await waitFor(() => expect(container.querySelector("[data-check-skills]")?.textContent).toContain("askmeclearly"));

  let answerHistory!: (data: ReturnType<typeof history>) => void;
  read.history.mockImplementationOnce(() => new Promise(resolve => { answerHistory = resolve; }));
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1", seq: 2 }} checklistItem={item()} />
  </QueryClientProvider>);
  await waitFor(() => expect(read.history).toHaveBeenCalledWith(expect.objectContaining({ at: "2" })));
  expect(container.querySelector("[data-check-skills]")).toBeNull();
  expect(container.querySelector(".bg-placeholder")).not.toBeNull();
  answerHistory(history({ at: 2, status: "ng" }));
  await waitFor(() => expect(container.querySelector("[data-check-skills]")?.textContent).toContain("alpacawork"));
  expect(container.querySelector("[data-check-skills]")?.textContent).not.toContain("askmeclearly");
});

test("while the selected verdict is read the whole detail body waits as one skeleton and then shows the verdict and details together", async () => {
  read.timeline.mockResolvedValue(timeline());
  let initial!: (data: ReturnType<typeof history>) => void;
  read.history.mockImplementationOnce(() => new Promise(resolve => { initial = resolve; }));
  const client = new QueryClient();
  const { container, rerender } = renderStage(undefined, item(), client);
  await waitFor(() => expect(read.history).toHaveBeenCalledTimes(1));
  expect(container.querySelector('[data-skeleton="text"]')).not.toBeNull();
  expect(container.querySelector("[data-check-details]")).toBeNull();
  expect(container.textContent).not.toContain("Pass condition text");
  initial(history());
  const stage = await waitFor(() => {
    const found = container.querySelector<HTMLElement>("[data-check-stage]");
    expect(found).toBeTruthy();
    return found!;
  });
  await waitFor(() => expect(within(stage).getByText("second note")).toBeTruthy());
  fireEvent.click(within(stage).getByRole("button", { name: /履歴/ }));

  let answer!: (data: ReturnType<typeof history>) => void;
  read.history.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1", seq: 2 }} checklistItem={item()} />
  </QueryClientProvider>);
  await waitFor(() => expect(read.history).toHaveBeenCalledWith(expect.objectContaining({ at: "2" })));

  expect(container.querySelector('[data-skeleton="text"]')).not.toBeNull();
  expect(container.querySelector("[data-check-details]")).toBeNull();
  expect(container.querySelector("[data-check-verdict-row]")).toBeNull();
  expect(container.querySelector("[data-check-status-row]")).toBeNull();
  expect(container.textContent).not.toContain("Pass condition text");
  expect(container.textContent).not.toContain("first note");
  expect(container.textContent).not.toContain("second note");
  expect(container.textContent).not.toContain("AI が読んだスキル");

  answer(history({ at: 2, status: "ng" }));
  await waitFor(() => expect(container.textContent).toContain("first note"));
  expect(container.querySelector('[data-skeleton="text"]')).toBeNull();
  expect(container.querySelector("[data-check-verdict-row]")).not.toBeNull();
  const details = container.querySelector<HTMLElement>("[data-check-details]");
  expect(details).not.toBeNull();
  expect(within(details!).getByText("Pass condition text")).toBeTruthy();
  expect(within(details!).getByText("Reason text")).toBeTruthy();
  expect(container.textContent).not.toContain("second note");
});

test("rapid verdict switches settle on the last choice", async () => {
  read.timeline.mockResolvedValue(timeline());
  read.history.mockResolvedValue(history());
  const client = new QueryClient();
  const { container, rerender } = renderStage(undefined, item(), client);
  const stage = await waitFor(() => {
    const found = container.querySelector<HTMLElement>("[data-check-stage]");
    expect(found).toBeTruthy();
    return found!;
  });
  await waitFor(() => expect(within(stage).getByText("second note")).toBeTruthy());
  fireEvent.click(within(stage).getByRole("button", { name: /履歴/ }));
  await within(stage).findByRole("button", { name: /1回目 NG/ });

  const pending = new Map<string, (data: ReturnType<typeof history>) => void>();
  read.history.mockImplementation((params: { at?: string }) => new Promise(resolve => {
    pending.set(params.at ?? "", resolve);
  }));
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1", seq: 2 }} checklistItem={item()} />
  </QueryClientProvider>);
  await waitFor(() => expect(pending.has("2")).toBe(true));
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1", seq: 3 }} checklistItem={item()} />
  </QueryClientProvider>);
  await waitFor(() => expect(pending.has("3")).toBe(true));

  expect(container.querySelector('[data-skeleton="text"]')).not.toBeNull();
  expect(container.querySelector("[data-check-details]")).toBeNull();
  expect(container.textContent).not.toContain("first note");
  expect(container.textContent).not.toContain("second note");

  pending.get("3")!(history({ at: 3, status: "ok" }));
  await waitFor(() => expect(container.textContent).toContain("second note"));
  expect(container.querySelector("[data-check-details]")).not.toBeNull();

  pending.get("2")!(history({ at: 2, status: "ng" }));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(container.textContent).toContain("second note");
  expect(container.textContent).not.toContain("first note");
});

test("a cached verdict is shown at once while its history is refreshed", async () => {
  read.timeline.mockResolvedValue(timeline());
  read.history.mockResolvedValue(history({ at: 2, status: "ng" }));
  const client = new QueryClient();
  const { container, rerender } = renderStage(2, item(), client);
  await waitFor(() => expect(container.textContent).toContain("first note"));
  expect(container.querySelector("[data-check-details]")).not.toBeNull();

  read.history.mockResolvedValueOnce(history({ at: 3, status: "ok" }));
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1", seq: 3 }} checklistItem={item()} />
  </QueryClientProvider>);
  await waitFor(() => expect(container.textContent).toContain("second note"));

  const calls = read.history.mock.calls.length;
  read.history.mockImplementationOnce(() => new Promise(() => {}));
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1", seq: 2 }} checklistItem={item()} />
  </QueryClientProvider>);
  await waitFor(() => expect(read.history.mock.calls.length).toBe(calls + 1));
  expect(read.history.mock.calls.at(-1)?.[0]).toMatchObject({ at: "2" });
  expect(container.querySelector('[data-skeleton="text"]')).toBeNull();
  expect(container.querySelector("[data-check-details]")).not.toBeNull();
  expect(container.textContent).toContain("first note");
  expect(container.textContent).not.toContain("second note");
});

test("a failed verdict read offers retry and shows the verdict and details together after it loads", async () => {
  read.timeline.mockResolvedValue(timeline());
  read.history.mockResolvedValue(history());
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container, rerender } = renderStage(undefined, item(), client);
  const stage = await waitFor(() => {
    const found = container.querySelector<HTMLElement>("[data-check-stage]");
    expect(found).toBeTruthy();
    return found!;
  });
  await waitFor(() => expect(within(stage).getByText("second note")).toBeTruthy());
  fireEvent.click(within(stage).getByRole("button", { name: /履歴/ }));
  await within(stage).findByRole("button", { name: /1回目 NG/ });

  read.history.mockRejectedValueOnce(new Error("unavailable"));
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1", seq: 2 }} checklistItem={item()} />
  </QueryClientProvider>);
  const retry = await waitFor(() => within(container).getByRole("button", { name: "再試行" }));
  expect(container.querySelector("[data-read-failure]")).not.toBeNull();
  expect(container.querySelector("[data-check-details]")).toBeNull();
  expect(container.textContent).not.toContain("Pass condition text");
  expect(container.textContent).not.toContain("first note");
  expect(container.textContent).not.toContain("second note");

  read.history.mockResolvedValueOnce(history({ at: 2, status: "ng" }));
  fireEvent.click(retry);
  await waitFor(() => expect(container.textContent).toContain("first note"));
  expect(container.querySelector("[data-check-details]")).not.toBeNull();
  expect(container.textContent).toContain("Pass condition text");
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
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1" }} checklistItem={catalogItem} />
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
  const details = within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details).getByText("AI が読んだスキル")).toBeTruthy());

  const labels = ["エージェント", "作業時間", "トークン", "会話"];
  const skills = within(details).getByText("AI が読んだスキル");
  for (const label of labels)
    expect(within(details).getByText(label).compareDocumentPosition(skills) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const agent = detailValue(details, "エージェント");
  expect(agent.querySelector("[data-agent-mark]")).toBeTruthy();
  expect(agent.textContent).toBe("claude-opus-5-5(high)");
  expect(agent.querySelector("[data-agent-effort]")?.textContent).toBe("(high)");
  expect(detailValue(details, "作業時間").textContent).toBe("5分");
  expect(detailValue(details, "トークン").textContent).toBe("1.2M");
  expect(within(detailValue(details, "会話")).getByText("新しい会話で引き継ぎ")).toBeTruthy();
  expect(within(detailValue(details, "会話")).getByText("会話の圧縮2回")).toBeTruthy();

  fireEvent.click(within(stage).getByRole("button", { name: /履歴/ }));
  const older = await within(stage).findByRole("button", { name: /1回目 NG/ });
  fireEvent.click(older);
  read.history.mockResolvedValueOnce(history({ at: 2, status: "ng", runIds: { ng: "R2", ok: "R1" } }));
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1", seq: 2 }} checklistItem={item()} />
  </QueryClientProvider>);
  await waitFor(() => expect(within(stage).getByText("first note")).toBeTruthy());
  const switchedDetails = within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(detailValue(switchedDetails, "エージェント").textContent).toBe("gpt-6.2-sol(medium)"));
  expect(detailValue(switchedDetails, "作業時間").textContent).toBe("12分");
  expect(detailValue(switchedDetails, "トークン").textContent).toBe("350k");
  expect(detailValue(switchedDetails, "会話").textContent).toBe("会話の圧縮1回");
});

test("a running confirming Run shows working time and tokens as working, and an unrecorded model, effort and tokens as History does", async () => {
  read.timeline.mockResolvedValue(timeline({ R1: runContext("R1", { endedAt: null, tokens: null }) }));
  read.history.mockResolvedValue(history());
  const first = renderStage();
  const stage = await waitFor(() => { const found = first.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details).getByText("エージェント")).toBeTruthy());
  expect(detailValue(details, "作業時間").textContent).toBe("作業中");
  expect(detailValue(details, "トークン").textContent).toBe("作業中");
  expect(detailValue(details, "会話").textContent).toBe("作業中");
  first.unmount();

  read.timeline.mockResolvedValue(timeline({ R1: runContext("R1", { modelId: null, effort: null, tokens: null, conversation: null }) }));
  read.history.mockResolvedValue(history());
  const second = renderStage();
  const stage2 = await waitFor(() => { const found = second.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details2 = within(stage2).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details2).getByText("エージェント")).toBeTruthy());
  expect(detailValue(details2, "エージェント").textContent).toBe("claude(不明)");
  expect(detailValue(details2, "作業時間").textContent).toBe("5分");
  expect(detailValue(details2, "トークン").textContent).toBe("記録なし");
  expect(detailValue(details2, "会話").textContent).toBe("記録なし");
});

test("a result with no confirming Run shows none of the Run rows", async () => {
  read.timeline.mockResolvedValue(timeline({ R1: runContext("R1") }));
  read.history.mockResolvedValue(history({ runIds: { ng: null, ok: null } }));
  const first = renderStage();
  const stage = await waitFor(() => { const found = first.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details).getByText("AI が読んだスキル")).toBeTruthy());
  for (const label of ["エージェント", "作業時間", "トークン", "会話"])
    expect(within(details).queryByText(label)).toBeNull();
  first.unmount();

  read.history.mockResolvedValue(history({ runIds: { ng: "R9", ok: "R9" } }));
  const second = renderStage();
  const stage2 = await waitFor(() => { const found = second.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details2 = within(stage2).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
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
    const details = within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
    await waitFor(() => expect(detailValue(details, "作業時間").textContent).toBe("作業中"));

    await vi.advanceTimersByTimeAsync(30_000);
    await waitFor(() => expect(read.timeline).toHaveBeenCalledTimes(2));
    expect(detailValue(details, "トークン").textContent).toBe("作業中");
    await vi.advanceTimersByTimeAsync(30_000);
    await waitFor(() => expect(detailValue(details, "作業時間").textContent).toBe("5分"));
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
  const details = within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details).getByText("経緯の補足記録を読み込めませんでした（点検結果はそのまま表示しています）")).toBeTruthy());
  for (const label of ["エージェント", "作業時間", "トークン"])
    expect(within(details).queryByText(label)).toBeNull();
  const retry = within(details).getByRole("button", { name: "再試行" });
  read.timeline.mockResolvedValueOnce(timeline({ R1: runContext("R1") }));
  fireEvent.click(retry);
  await waitFor(() => expect(detailValue(details, "作業時間").textContent).toBe("5分"));
  expect(read.timeline).toHaveBeenCalledTimes(2);
});

test("the check stage omits the redundant status icon from the heading and shows the status icon on the verdict or status row", async () => {
  read.timeline.mockResolvedValue({ task: "T1", item: "C1", runs: {}, entries: [] } as TaskChecklistTimeline);
  read.history.mockResolvedValue(history());
  const okView = renderStage();
  const okStage = await waitFor(() => { const found = okView.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const header = okStage.querySelector<HTMLElement>("[data-check-header]")!;
  expect(header.querySelector("[data-verdict-square]")).toBeNull();
  expect(header.querySelector('svg[data-icon="done"], svg[data-icon="failed"], svg[data-icon="todo"], svg[data-icon="setAside"]')).toBeNull();
  expect(okStage.querySelector("[data-check-verdict-row] [data-verdict-square='ok']")).toBeTruthy();
  okView.unmount();

  read.history.mockResolvedValue({
    task: "T1", item: "C1", text: "Excluded check", verdicts: [],
    now: { status: "excluded", verdict: null }, asOf: null,
  });
  const excludedView = renderStage(undefined, { ...item(), status: "excluded" });
  const excludedStage = await waitFor(() => { const found = excludedView.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  expect(excludedStage.querySelector("[data-check-header] svg")).toBeNull();
  const statusRow = excludedStage.querySelector<HTMLElement>('[data-check-status-row="excluded"]');
  expect(statusRow?.querySelector('svg[data-icon="setAside"]')).toBeTruthy();
  expect(statusRow?.textContent).toContain("対象外");
});

test("in panel presentation the check stage omits the header when there is no history and keeps only the history toggle when history exists", async () => {
  read.timeline.mockResolvedValue({ task: "T1", item: "C1", runs: {}, entries: [] } as TaskChecklistTimeline);
  read.history.mockResolvedValue({
    task: "T1", item: "C1", text: "Single check", verdicts: [verdict(2, "ok", "looks good")],
    now: { status: "ok", verdict: 2 }, asOf: null,
  });
  const single = renderStage(undefined, item(), new QueryClient(), "panel");
  const singleStage = await waitFor(() => { const found = single.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  expect(singleStage.querySelector("[data-check-header]")).toBeNull();
  expect(singleStage.querySelector("h2")).toBeNull();
  single.unmount();

  read.history.mockResolvedValue(history());
  const multi = renderStage(undefined, item(), new QueryClient(), "panel");
  const multiStage = await waitFor(() => { const found = multi.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  expect(multiStage.querySelector("h2")).toBeNull();
  const panelHeader = multiStage.querySelector<HTMLElement>("[data-check-header]");
  expect(panelHeader).toBeTruthy();
  expect(within(panelHeader!).getByRole("button", { name: /履歴/ })).toBeTruthy();
});
