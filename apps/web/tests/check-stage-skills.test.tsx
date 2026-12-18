import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { startI18n } from "@alpacawork/i18n";
import type { TaskChecklistTimeline, TaskChecklistView } from "@alpacawork/contract";
import { useConnection } from "@/data/connection";

const read = vi.hoisted(() => ({ timeline: vi.fn(), history: vi.fn(), people: vi.fn(() => ({ runs: new Map() })) }));
vi.mock("@/data/queries", async original => ({ ...await original<object>(), useWorkspaceInfo: () => "root", useReaderPeople: () => read.people() }));
vi.mock("@/data/turns", async original => ({ ...await original<object>(), turnResources: {
  checklist: (root: string, task: string, last: string) => ({ queryKey: ["history-checklist", root, task], queryFn: async () => ({ of: last, checklist: null }) }),
  checklistTimeline: (_root: string, task: string, item: string, seq: number) => ({ queryKey: ["timeline", task, item, seq], queryFn: read.timeline, retry: false }),
} }));
vi.mock("@/features/reader/deliverable-data", async original => {
  const actual = await original<object>();
  return { ...actual, deliverableReadOptions: (_root: string, _schema: unknown, params: Record<string, string>) => ({
    queryKey: ["deliverable-history", params.task, params.check, params.at ?? ""],
    staleTime: 0,
    queryFn: () => read.history(params),
  }) };
});
import { CheckStage } from "@/features/reader/CheckStage";

beforeAll(async () => { document.documentElement.dataset.language = "ja"; await startI18n(); });
afterEach(() => {
  cleanup();
  read.history.mockReset();
  read.timeline.mockReset();
  read.people.mockReset();
  read.people.mockReturnValue({ runs: new Map() });
  useConnection.setState({ offline: true });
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
  startedAt: "2026-12-04T10:00:00Z", endedAt: "2026-12-04T10:05:00Z", resumes: null, tokens: 1_200_000, ...extra,
});
const timeline = (runs: TaskChecklistTimeline["runs"] = {}): TaskChecklistTimeline => ({
  task: "T1", item: "C1", runs,
  entries: [
    entry("before", "2026-12-04T10:02:00Z", ["alpacawork"]),
    entry("between", "2026-12-04T10:06:00Z", ["askmeclearly"]),
    entry("after", "2026-12-04T10:08:00Z", ["letmesketch"]),
  ],
} as TaskChecklistTimeline);

const renderStage = (targetSeq?: number, targetItem: Item = item(), client = new QueryClient()) => {
  const view = render(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1", ...(targetSeq === undefined ? {} : { seq: targetSeq }) }} checklistItem={targetItem} />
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
  const olderSkills = await waitFor(() => within(details).getByText("AI が読んだスキル").parentElement!);
  expect(within(olderSkills).getAllByRole("listitem").map(row => row.textContent)).toEqual(["alpacawork"]);
  expect(details.textContent).toContain("Pass condition text");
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

test("the check stage shows the confirming agent, model, effort, work time and tokens above the skills read and changes them with the verdict", async () => {
  read.timeline.mockResolvedValue(timeline({
    R1: runContext("R1"),
    R2: runContext("R2", { agent: "codex", modelId: "gpt-6.2-sol", effort: "medium",
      startedAt: "2026-12-04T10:00:00Z", endedAt: "2026-12-04T10:12:00Z", tokens: 350_000 }),
  }));
  read.history.mockResolvedValue(history({ runIds: { ng: "R2", ok: "R1" } }));
  const client = new QueryClient();
  const { container, rerender } = renderStage(undefined, item(), client);
  const stage = await waitFor(() => { const found = container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details).getByText("AI が読んだスキル")).toBeTruthy());

  const labels = ["エージェント", "モデル", "effort", "作業時間", "トークン"];
  const skills = within(details).getByText("AI が読んだスキル");
  for (const label of labels)
    expect(within(details).getByText(label).compareDocumentPosition(skills) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const agent = detailValue(details, "エージェント");
  expect(agent.querySelector("[data-agent-mark]")).toBeTruthy();
  expect(agent.textContent).toBe("claude");
  expect(detailValue(details, "モデル").textContent).toBe("claude-opus-5-5");
  expect(detailValue(details, "effort").textContent).toBe("high");
  expect(detailValue(details, "作業時間").textContent).toBe("5分");
  expect(detailValue(details, "トークン").textContent).toBe("1.2M");

  fireEvent.click(within(stage).getByRole("button", { name: /履歴/ }));
  const older = await within(stage).findByRole("button", { name: /1回目 NG/ });
  fireEvent.click(older);
  read.history.mockResolvedValueOnce(history({ at: 2, status: "ng", runIds: { ng: "R2", ok: "R1" } }));
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1", seq: 2 }} checklistItem={item()} />
  </QueryClientProvider>);
  await waitFor(() => expect(within(stage).getByText("first note")).toBeTruthy());
  await waitFor(() => expect(detailValue(details, "モデル").textContent).toBe("gpt-6.2-sol"));
  expect(detailValue(details, "エージェント").textContent).toBe("codex");
  expect(detailValue(details, "effort").textContent).toBe("medium");
  expect(detailValue(details, "作業時間").textContent).toBe("12分");
  expect(detailValue(details, "トークン").textContent).toBe("350k");
});

test("a running confirming Run shows working time and tokens as working, and unrecorded model, effort and tokens as not recorded", async () => {
  read.timeline.mockResolvedValue(timeline({ R1: runContext("R1", { endedAt: null, tokens: null }) }));
  read.history.mockResolvedValue(history());
  const first = renderStage();
  const stage = await waitFor(() => { const found = first.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details).getByText("エージェント")).toBeTruthy());
  expect(detailValue(details, "作業時間").textContent).toBe("作業中");
  expect(detailValue(details, "トークン").textContent).toBe("作業中");
  first.unmount();

  read.timeline.mockResolvedValue(timeline({ R1: runContext("R1", { modelId: null, effort: null, tokens: null }) }));
  read.history.mockResolvedValue(history());
  const second = renderStage();
  const stage2 = await waitFor(() => { const found = second.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details2 = within(stage2).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details2).getByText("エージェント")).toBeTruthy());
  expect(detailValue(details2, "エージェント").textContent).toBe("claude");
  expect(detailValue(details2, "モデル").textContent).toBe("記録なし");
  expect(detailValue(details2, "effort").textContent).toBe("記録なし");
  expect(detailValue(details2, "作業時間").textContent).toBe("5分");
  expect(detailValue(details2, "トークン").textContent).toBe("記録なし");
});

test("a result with no confirming Run shows none of the Run rows", async () => {
  read.timeline.mockResolvedValue(timeline({ R1: runContext("R1") }));
  read.history.mockResolvedValue(history({ runIds: { ng: null, ok: null } }));
  const first = renderStage();
  const stage = await waitFor(() => { const found = first.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details).getByText("AI が読んだスキル")).toBeTruthy());
  for (const label of ["エージェント", "モデル", "effort", "作業時間", "トークン"])
    expect(within(details).queryByText(label)).toBeNull();
  first.unmount();

  read.history.mockResolvedValue(history({ runIds: { ng: "R9", ok: "R9" } }));
  const second = renderStage();
  const stage2 = await waitFor(() => { const found = second.container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details2 = within(stage2).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details2).getByText("AI が読んだスキル")).toBeTruthy());
  for (const label of ["エージェント", "モデル", "effort", "作業時間", "トークン"])
    expect(within(details2).queryByText(label)).toBeNull();
});

test("the check stage reads the timeline again when the confirming Run ends", async () => {
  useConnection.setState({ offline: false });
  read.timeline.mockResolvedValueOnce(timeline({ R1: runContext("R1", { endedAt: null, tokens: null }) }));
  read.timeline.mockResolvedValueOnce(timeline({ R1: runContext("R1") }));
  read.history.mockResolvedValue(history());
  read.people.mockReturnValue({ runs: new Map([["R1", { id: "R1", state: "running", endedAt: null }]]) });
  const client = new QueryClient();
  const { container, rerender } = renderStage(undefined, item(), client);
  const stage = await waitFor(() => { const found = container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details).getByText("エージェント")).toBeTruthy());
  expect(detailValue(details, "作業時間").textContent).toBe("作業中");
  expect(detailValue(details, "トークン").textContent).toBe("作業中");
  expect(read.timeline).toHaveBeenCalledTimes(1);

  read.people.mockReturnValue({ runs: new Map([["R1", { id: "R1", state: "succeeded", endedAt: "2026-12-04T10:05:00Z" }]]) });
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1" }} checklistItem={item()} />
  </QueryClientProvider>);
  await waitFor(() => expect(read.timeline).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(detailValue(details, "作業時間").textContent).toBe("5分"));
  expect(detailValue(details, "トークン").textContent).toBe("1.2M");
  expect(read.timeline).toHaveBeenCalledTimes(2);
});

test("the check stage reads the timeline again when the confirming Run leaves the people index", async () => {
  useConnection.setState({ offline: false });
  read.timeline.mockResolvedValueOnce(timeline({ R1: runContext("R1", { endedAt: null, tokens: null }) }));
  read.timeline.mockResolvedValueOnce(timeline({ R1: runContext("R1") }));
  read.history.mockResolvedValue(history());
  read.people.mockReturnValue({ runs: new Map([["R1", { id: "R1", state: "running", endedAt: null }]]) });
  const client = new QueryClient();
  const { container, rerender } = renderStage(undefined, item(), client);
  const stage = await waitFor(() => { const found = container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(detailValue(details, "作業時間").textContent).toBe("作業中"));

  read.people.mockReturnValue({ runs: new Map([["R2", { id: "R2", state: "running", endedAt: null }]]) });
  rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1" }} checklistItem={item()} />
  </QueryClientProvider>);
  await waitFor(() => expect(detailValue(details, "作業時間").textContent).toBe("5分"));
  expect(detailValue(details, "トークン").textContent).toBe("1.2M");
});

test("the check stage reads the timeline again when a later verdict's Run ends while the check stays open", async () => {
  useConnection.setState({ offline: false });
  read.timeline.mockResolvedValueOnce(timeline({ R1: runContext("R1", { endedAt: null, tokens: null }) }));
  read.timeline.mockResolvedValueOnce(timeline({ R1: runContext("R1") }));
  read.history.mockResolvedValue(history());
  read.people.mockReturnValue({ runs: new Map([["R1", { id: "R1", state: "running", endedAt: null }]]) });
  const client = new QueryClient();
  const { container, rerender } = renderStage(undefined, item(), client);
  const stage = await waitFor(() => { const found = container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = () => within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(detailValue(details(), "作業時間").textContent).toBe("作業中"));
  const show = (checked: Item) => rerender(<QueryClientProvider client={client}>
    <CheckStage target={{ kind: "checklist", task: "T1", item: "C1" }} checklistItem={checked} />
  </QueryClientProvider>);
  read.people.mockReturnValue({ runs: new Map([["R1", { id: "R1", state: "succeeded", endedAt: "2026-12-04T10:05:00Z" }]]) });
  show(item());
  await waitFor(() => expect(detailValue(details(), "作業時間").textContent).toBe("5分"));

  const later = item();
  later.events = [...later.events, { ...later.events[2]!, seq: 4, run: "R2", at: "2026-12-04T10:09:00Z" }];
  const laterHistory = history();
  laterHistory.verdicts.push(verdict(4, "ok", "third note", "R2"));
  laterHistory.now = { status: "ok", verdict: 4 };
  read.history.mockResolvedValue(laterHistory);
  read.timeline.mockResolvedValueOnce(timeline({ R1: runContext("R1"), R2: runContext("R2", { endedAt: null, tokens: null }) }));
  read.timeline.mockResolvedValueOnce(timeline({ R1: runContext("R1"), R2: runContext("R2", { endedAt: "2026-12-04T10:04:00Z", tokens: 18_000 }) }));
  read.people.mockReturnValue({ runs: new Map([["R1", { id: "R1", state: "succeeded", endedAt: "2026-12-04T10:05:00Z" }], ["R2", { id: "R2", state: "running", endedAt: null }]]) });
  show(later);
  await client.invalidateQueries({ queryKey: ["deliverable-history"] });
  await waitFor(() => expect(detailValue(details(), "トークン").textContent).toBe("作業中"));

  read.people.mockReturnValue({ runs: new Map([["R2", { id: "R2", state: "succeeded", endedAt: "2026-12-04T10:04:00Z" }]]) });
  show(later);
  await waitFor(() => expect(detailValue(details(), "作業時間").textContent).toBe("4分"));
  expect(detailValue(details(), "トークン").textContent).toBe("18k");
});

test("the check stage says when the confirming Run's timeline could not be read and offers retry", async () => {
  read.timeline.mockRejectedValueOnce(new Error("unavailable"));
  read.history.mockResolvedValue(history());
  const { container } = renderStage();
  const stage = await waitFor(() => { const found = container.querySelector<HTMLElement>("[data-check-stage]"); expect(found).toBeTruthy(); return found!; });
  const details = within(stage).getByText("合格条件").closest("[data-check-details]") as HTMLElement;
  await waitFor(() => expect(within(details).getByText("経緯の補足記録を読み込めませんでした（点検結果はそのまま表示しています）")).toBeTruthy());
  for (const label of ["エージェント", "モデル", "effort", "作業時間", "トークン"])
    expect(within(details).queryByText(label)).toBeNull();
  const retry = within(details).getByRole("button", { name: "再試行" });
  read.timeline.mockResolvedValueOnce(timeline({ R1: runContext("R1") }));
  fireEvent.click(retry);
  await waitFor(() => expect(detailValue(details, "作業時間").textContent).toBe("5分"));
  expect(read.timeline).toHaveBeenCalledTimes(2);
});
