import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, expect, test, vi } from "vitest";
import { checkAgentsText } from "@alpacawork/contract/config-yaml";
import { defaultUiLocale } from "@alpacawork/core/ui-language";
import { i18n, activateLocale } from "@alpacawork/i18n";
import { modelRuleId, type HistoryRestorePlan, type ModelRuleKey, type ModelRuleView } from "@alpacawork/contract";
import { SettingsDialog } from "./settings-fixture";
import { RestoreDrawer } from "../src/features/change-history/RestoreDrawer";
import { ModelSettings } from "../src/features/panels/ModelSettings";
import { useDirectWriteRecovery } from "../src/features/reader/recovery";
import { Toaster } from "../src/components/ui/toaster";
import { scopedAnswer } from "./scoped-fixture";
import { queryClient } from "../src/data/query-client";
import { resources } from "../src/data/resources";
import { useDialogStore } from "../src/state/dialog-store";
import { TestWorkspace, dto, project, screenData, serverSettingsFixture, tree, PROJECT_TASK } from "./fixtures";
import { answer, setupForms, successToasts } from "./forms-fixture";
import { problemResponse } from "./problem";
import { modelOrderKey } from "@alpacawork/contract";
const buildRow = { kind: "row", project: null, work: "W1" } as const;

setupForms();

afterAll(async () => {
  await activateLocale(defaultUiLocale);
});

const AGENTS = `agents:
  claude:
    params:
      model: [opus, sonnet]
      effort: [high, low]
`;

const serverSettings = () =>
  serverSettingsFixture({
    hash: "a".repeat(64),
    agentsText: AGENTS,
    agents: checkAgentsText(AGENTS).agents!,
    aiStack: [{ agent: "claude", values: { model: "opus", effort: "high" } }],
    coordinatorAiStack: [{ agent: "claude", values: { model: "sonnet", effort: "low" } }],
  });

const NOW = "2026-12-19T00:00:00Z";

function rowView(
  key: ModelRuleKey,
  id: number,
  content: NonNullable<ModelRuleView["active"]>["content"],
): ModelRuleView & { availability: null } {
  const version = {
    id,
    key,
    version: 1,
    content,
    state: "normal" as const,
    expiresAt: null,
    returnVersion: null,
    trial: null,
    origin: "user" as const,
    changeId: "seed",
    createdAt: NOW,
  };
  return {
    key,
    latestVersion: 1,
    activeVersion: id,
    latest: version,
    active: version,
    expiry: null,
    unavailable: [],
    reviewTarget: false,
    availability: null,
  };
}

function makeModelRows() {
  const globalRow = rowView(buildRow, 1, { name: "Build", description: "", parent: null, deleted: false });
  const defaultOrder = rowView(modelOrderKey(null), 2, {
    prefix: [{ agent: "claude", values: { model: "opus", effort: "high" } }],
    preferTo: [],
  });
  const coordinatorOrder = rowView(modelOrderKey(null, null, null, true), 3, {
    prefix: [{ agent: "claude", values: { model: "sonnet", effort: "low" } }],
    preferTo: [],
  });
  const projectWorkOrder = rowView(modelOrderKey(PROJECT_TASK, "W1"), 4, {
    prefix: [{ agent: "claude", values: { model: "sonnet", effort: "high" } }],
    preferTo: [],
  });
  return { globalRow, defaultOrder, coordinatorOrder, projectWorkOrder };
}

function mockModelsApi(options: {
  coordinatorAvailable?: boolean;
  nextWork?: () => string;
  addedOrders?: (scope: string | null) => Promise<ReturnType<typeof rowView>[]>;
  child?: boolean;
  deleted?: boolean;
  history?: unknown[];
  onSet: (body: { changes: Array<{ key: ModelRuleKey; content?: unknown }> }) => Response;
}) {
  const { globalRow, defaultOrder, coordinatorOrder, projectWorkOrder } = makeModelRows();
  const { availability: _availability, ...relatedOrder } = projectWorkOrder;
  const child = rowView({ kind: 'row', project: null, work: 'W2' }, 5,
    { name: 'Details', description: '', parent: 'W1', deleted: false });
  const deletedKey = { kind: 'row', project: null, work: 'W3' } as const;
  const deleted = rowView(deletedKey, 6, { name: 'Build', description: '', parent: null, deleted: true });
  const { availability: _deletedAvailability, ...base } = deleted;
  const previous = rowView(deletedKey, 7, { name: 'Build', description: '', parent: null, deleted: false }).active;
  const available = { agent: "claude", effective: { agent: "claude", model: "opus", effort: "high" } };
  const coordinatorFirst = options.coordinatorAvailable === false
    ? null
    : { agent: "claude", effective: { agent: "claude", model: "sonnet", effort: "low" } };

  return vi.spyOn(globalThis, "fetch").mockImplementation(async (url: unknown, init?: RequestInit) => {
    const href = String(url);
    if (href.includes("/api/commands/config/get") || href.includes("/api/commands/config/inspect")) return answer(serverSettings());
    if (href.includes("/api/update/status")) return answer({ kind: "unmanaged" });
    if (String(url).includes("/api/commands/scoped-settings/get")) return answer(scopedAnswer(null));
    if (href.includes("/api/telemetry/status")) return answer({ state: "blocked", blockedBy: "test", id: "00000000-0000-4000-8000-000000000000", digest: null });
    if (href.includes("/api/environment-file")) return answer({ path: "/fixture-home/.alpacawork/config/env", state: "absent", applied: 0, skipped: [] });
    if (href.includes("/api/commands/model/rules/get")) return answer({ rows: [], history: options.history ?? [] });
    if (href.includes("/api/commands/model/rules/list")) {
      const parsed = new URL(href, "http://localhost");
      if (options.deleted && parsed.searchParams.get('deleted')) {
        return answer({ rows: [deleted], ...(parsed.searchParams.has('work') && {
          editor: { nextWork: 'W4', previews: [], targets: [], restoration: [{ base, version: previous }] },
        }) });
      }
      const scope = parsed.searchParams.get("project");
      const rows = scope === PROJECT_TASK
        ? [globalRow, defaultOrder, coordinatorOrder, projectWorkOrder]
        : [globalRow, defaultOrder, coordinatorOrder];
      if (options.addedOrders) rows.push(...await options.addedOrders(scope));
      return answer({
        rows: [...rows, ...(options.child ? [child] : [])],
        editor: {
          nextWork: options.nextWork?.() ?? "W2",
          related: scope ? [] : [relatedOrder],
          targets: [],
          previews: [
            { key: modelOrderKey(null), first: available },
            { key: modelOrderKey(null, null, null, true), first: coordinatorFirst },
            { key: modelOrderKey(scope, "W1"), first: available },
          ],
        },
      });
    }
    if (href.includes("/api/commands/model/rules/set")) {
      return options.onSet(JSON.parse(String(init?.body ?? "{}")));
    }
    throw new Error(`Unexpected request: ${href}`);
  });
}

test.each([null, PROJECT_TASK])('with no work registered, the guide says what one does and its samples wait for Save (project %s)', async scope => {
  const set = vi.fn((_changes: { key: ModelRuleKey; content?: unknown }[]) => answer({ rows: [], hidden: [], changeId: 'saved' }));
  const models = mockModelsApi({ onSet: body => set(body.changes) }).getMockImplementation()!;
  const { defaultOrder, coordinatorOrder } = makeModelRows();
  const sonnet = { agent: 'claude', values: { model: 'sonnet', effort: 'low' } };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => String(url).includes('/api/commands/model/rules/list')
    ? answer({ rows: [defaultOrder, coordinatorOrder], editor: { nextWork: 'W1', related: [], targets: [], previews: [],
      samples: [{ name: 'Research', description: 'Look things up', prefix: [sonnet] }, { name: 'Review', description: '', prefix: [sonnet] }] } })
    : models(url, init));
  await act(async () => { await activateLocale('en'); });
  const actions = document.body.appendChild(document.createElement('div'));
  const served = tree({ tasks: [dto(), project({ id: PROJECT_TASK, title: 'Alpha' })] });
  queryClient.setQueryData(resources.serverSettings(served.root).queryKey, serverSettings());
  render(<TestWorkspace data={screenData(served)}>
    <ModelSettings project={scope ?? undefined} actions={actions} />
  </TestWorkspace>);
  const guide = () => document.querySelector<HTMLElement>('[data-works-none]')!;
  await waitFor(() => expect(guide()).not.toBeNull());
  expect(guide().textContent).toContain('if you add "Research" with sonnet,');
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Add work' })).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Add samples' }));
  expect(guide()).toBeNull();
  expect(set).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(guide()).not.toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Add samples' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
  await waitFor(() => expect(set).toHaveBeenCalledOnce());
  expect(set.mock.calls[0]![0].map(({ key }) => [key.kind, key.project, key.work])).toEqual(
    ['W1', 'W2'].flatMap(work => [['row', scope, work], ['order', scope, work]]));
  actions.remove();
});

test('deleting a folded parent reveals its removed children and hands focus to undo and back', async () => {
  mockModelsApi({ child: true, onSet: () => answer({ rows: [], hidden: [], changeId: 'unused' }) });
  await act(async () => { await activateLocale('en'); });
  await openModelsTab();
  const details = screen.getByRole('heading', { name: 'Details' });
  fireEvent.click(screen.getByRole('button', { name: 'Collapse "Build" (1 inside)' }));
  expect(details.closest('[hidden]')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit "Build"' }));
  const remove = screen.getByRole('button', { name: 'Delete "Build"' });
  remove.focus();
  fireEvent.click(remove);
  expect(details.closest('[hidden]')).toBeNull();
  const undo = screen.getByRole('button', { name: 'Undo' });
  expect(document.activeElement).toBe(undo);
  fireEvent.click(undo);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit "Build"' }));
});

test('Save goes to a row still being named after its parent\'s own order is set to be cleared', async () => {
  const own = rowView(modelOrderKey(null, 'W1'), 8, { prefix: [{ agent: 'claude', values: { model: 'opus', effort: 'high' } }], preferTo: [] });
  mockModelsApi({ addedOrders: async () => [own], onSet: () => answer({ rows: [], hidden: [], changeId: 'unused' }) });
  await act(async () => { await activateLocale('en'); });
  await openModelsTab();
  const t = i18n.getFixedT('en', 'panels');
  fireEvent.click(screen.getByRole('button', { name: 'Edit "Build"' }));
  fireEvent.click(screen.getByRole('button', { name: t('models.addChild') }));
  fireEvent.change(document.querySelector('[data-add-row] input')!, { target: { value: 'Details' } });
  fireEvent.click(screen.getByRole('button', { name: t('models.clearNamed', { name: 'Build' }) }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-add-row] input')));
  expect((document.activeElement as HTMLInputElement).value).toBe('Details');
});

test('retyping the year of an expiry keeps the date and time beside it', async () => {
  // Years this old ran on local mean time, whose offset has seconds.
  vi.stubEnv('TZ', 'Asia/Tokyo');
  mockModelsApi({ onSet: () => answer({ rows: [], hidden: [], changeId: 'unused' }) });
  await act(async () => { await activateLocale('en'); });
  await openModelsTab();
  fireEvent.click(screen.getByRole('button', { name: 'Edit "Default for owners and members"' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'How long to use it' }), { target: { value: 'temporary' } });
  const until = screen.getByLabelText<HTMLInputElement>('Ends');
  for (const year of ['2027', '0002', '0020', '0202', '2028']) {
    fireEvent.change(until, { target: { value: `${year}-01-10T18:00` } });
    expect(until.value).toBe(`${year}-01-10T18:00`);
  }
  vi.unstubAllEnvs();
});

test('a restoration conflict directs the user to the editable row with the same name', async () => {
  const onSet = vi.fn(() => answer({ rows: [], hidden: [], changeId: 'unused' }));
  mockModelsApi({ deleted: true, onSet });
  await act(async () => { await activateLocale('en'); });
  await openModelsTab();
  fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Deleted work' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Restore "Build"' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Save$/ }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Rename the existing one');
  fireEvent.click(within(alert).getByRole('button', { name: 'Go to what needs fixing' }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name of the work' })));
  expect(onSet).not.toHaveBeenCalled();
});

test("restoring a project's row whose name the workspace has taken says where that name is, not to a row this tab cannot rename", async () => {
  const gone = rowView({ kind: "row", project: PROJECT_TASK, work: "W9" }, 9, { name: "Build", description: "", parent: null, deleted: true });
  const { availability: _availability, ...base } = gone;
  const version = { ...gone.latest!, id: 8, content: { name: "Build", description: "", parent: null, deleted: false } };
  const models = mockModelsApi({ onSet: vi.fn() }).getMockImplementation()!;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => String(url).includes("deleted=true")
    ? answer({ rows: [gone], editor: { nextWork: "W10", previews: [], targets: [], restoration: [{ base, version }] } }) : models(url, init));
  await act(async () => { await activateLocale("en"); });
  const actions = document.body.appendChild(document.createElement("div"));
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), project({ id: PROJECT_TASK, title: "Alpha" })] }))}>
    <ModelSettings project={PROJECT_TASK} actions={actions} />
  </TestWorkspace>);
  await screen.findByRole("button", { name: 'Edit "Build"' });
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Deleted work" }));
  fireEvent.click(await screen.findByRole("button", { name: 'Restore "Build"' }));
  fireEvent.click(await screen.findByRole("button", { name: /^Save$/ }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain('"Build" is already used in Global');
  expect(within(alert).queryByRole("button", { name: "Go to what needs fixing" })).toBeNull();
  actions.remove();
});

test("saving or discarding an edit leaves the AI's row on screen instead of bringing in a new one", async () => {
  let saved = false;
  mockModelsApi({
    addedOrders: async () => saved ? [rowView(modelOrderKey(null), 9, {
      prefix: [{ agent: "claude", values: { model: "sonnet", effort: "high" } }], preferTo: [],
    })] : [],
    onSet: () => { saved = true; return answer({ rows: [], hidden: [], changeId: "saved" }); },
  });
  await act(async () => { await activateLocale("en"); });
  await openModelsTab();
  fireEvent.click(screen.getByRole("button", { name: "Edit \"Default for owners and members\"" }));
  const row = () => document.querySelector<HTMLElement>("[data-ai-stack-row]")!;
  const model = () => within(row()).getByRole<HTMLSelectElement>("combobox", { name: /model/i });
  const shown = row();

  fireEvent.change(model(), { target: { value: "sonnet" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  const discard = screen.getByRole<HTMLButtonElement>("button", { name: "Discard changes" });
  await waitFor(() => expect(discard.disabled).toBe(true));
  expect(model().value).toBe("sonnet");
  expect(row()).toBe(shown);

  fireEvent.change(model(), { target: { value: "opus" } });
  fireEvent.click(discard);
  expect(model().value).toBe("sonnet");
  expect(row()).toBe(shown);
});

function Recovery() { useDirectWriteRecovery(); return null; }

test("a lost model save has one check that settles the draft", async () => {
  let lost = true;
  mockModelsApi({ onSet: () => {
    if (lost) { lost = false; throw new TypeError("No answer"); }
    return answer({ rows: [], hidden: [], changeId: "saved" });
  } });
  await openModelsTab();
  fireEvent.click(screen.getByRole("button", { name: 'Edit "Default for owners and members"' }));
  const row = document.querySelector<HTMLElement>("[data-ai-stack-row]")!;
  fireEvent.change(within(row).getByRole("combobox", { name: /model/i }), { target: { value: "sonnet" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  const check = await screen.findByRole("button", { name: "Check save result" });
  expect(document.querySelector("[data-toast-action]")).toBeNull();
  expect(successToasts()).toHaveLength(0);
  fireEvent.click(check);
  await waitFor(() => expect(successToasts()).toHaveLength(1));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Save$/ }).disabled).toBe(true);
});

async function openModelsTab() {
  const data = screenData(tree({ tasks: [dto(), project({ id: PROJECT_TASK, title: "Alpha" })] }));
  useDialogStore.getState().open("settings", { tab: "models" });
  render(<TestWorkspace data={data}><Recovery /><SettingsDialog /><Toaster /></TestWorkspace>);
  await waitFor(() => expect(screen.getByRole("button", { name: "Edit \"Default for owners and members\"" })).toBeTruthy());
}

test("opening Models defers General and AI reads until their first visit and shares the environment file", async () => {
  const fetcher = mockModelsApi({ onSet: vi.fn() });
  const reads = () => fetcher.mock.calls.map(([url]) => new URL(String(url), location.href).pathname)
    .filter(path => ["/api/commands/config/inspect", "/api/commands/scoped-settings/get", "/api/telemetry/status", "/api/environment-file"].includes(path));
  await openModelsTab();
  expect(reads()).toEqual([]);
  const visit = (name: string) => fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });
  visit("Agents");
  await waitFor(() => expect(reads().sort()).toEqual(["/api/commands/config/inspect", "/api/environment-file"]));
  visit("General");
  await waitFor(() => expect(reads().sort()).toEqual([
    "/api/commands/config/inspect", "/api/commands/scoped-settings/get", "/api/environment-file", "/api/telemetry/status",
  ]));
  visit("Agents");
  expect(reads()).toHaveLength(4);
});

test("work_in_use refusal keeps the deletion and its dependent edits so the user can retry", async () => {
  const bodies: Array<{ changes: Array<{ key: ModelRuleKey; content?: unknown }> }> = [];
  let attempt = 0;
  mockModelsApi({
    onSet: (body) => {
      bodies.push(body);
      attempt += 1;
      if (attempt === 1) {
        return problemResponse("invalid_input", 'Cannot remove work type "Build"', {
          key: buildRow,
          detail: {
            kind: "work_in_use",
            work: "W1",
            placements: [{ id: "A1", task: "T15" }, { id: "A2", task: "T15" }],
          },
        });
      }
      return answer({ rows: [], hidden: [], changeId: "saved-1" });
    },
  });

  await act(async () => { await activateLocale("en"); });
  await openModelsTab();

  fireEvent.click(screen.getByRole("button", { name: "Edit \"Build\"" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete \"Build\"" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Change reason (optional)" }), { target: { value: "Drop Build" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

  await waitFor(() => {
    const text = screen.getByRole("alert").textContent ?? "";
    expect(text).toContain("Build");
    expect(text).toContain("Tasks with an assigned AI: T15");
    expect(text.indexOf("Tasks with an assigned AI: T15")).toBeLessThan(text.indexOf("Your changes have been kept."));
  });

  expect(bodies[0]).toMatchObject({ reason: "Drop Build" });
  fireEvent.click(screen.getByRole("checkbox", { name: "Enter a reason for each kind of work" }));
  const reasons = screen.getAllByRole("textbox", { name: /›/ });
  expect(reasons).toHaveLength(2);
  fireEvent.change(reasons[0]!, { target: { value: "Drop Build" } });
  expect((screen.getByRole("button", { name: /^Save$/ }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

  await waitFor(() => expect(bodies).toHaveLength(2));
  expect(bodies[1]).not.toHaveProperty("reason");
  expect(bodies[1]!.changes).toMatchObject([{ reason: "Drop Build" }, { reason: "" }]);
  expect(bodies[1]!.changes.map((c) => c.key)).toEqual(
    expect.arrayContaining([buildRow, modelOrderKey(PROJECT_TASK, "W1")]),
  );
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

test("no_launch_candidates refusal shows the affected setting and recovery guidance, keeps drafts, and succeeds after fixing", async () => {
  const bodies: Array<{ changes: Array<{ key: ModelRuleKey; content?: unknown }> }> = [];
  let attempt = 0;
  mockModelsApi({
    onSet: (body) => {
      bodies.push(body);
      attempt += 1;
      if (attempt === 1) {
        return problemResponse("invalid_input", "The order has no eligible launch candidates", {
          kind: "no_launch_candidates",
          availability: { first: null, candidates: [], invalid: [] },
        });
      }
      return answer({ rows: [], hidden: [], changeId: "saved-2" });
    },
  });

  await act(async () => { await activateLocale("en"); });
  await openModelsTab();

  fireEvent.click(screen.getByRole("button", { name: "Edit \"Coordinator\"" }));
  const after = screen.getByRole("combobox", { name: "When none of them is available" });
  fireEvent.change(after, { target: { value: "stop" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Change reason (optional)" }), { target: { value: "Pin coordinator" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

  await waitFor(() => {
    const text = screen.getByRole("alert").textContent ?? "";
    expect(text).toContain("Global › Coordinator");
    expect(text).toContain("Models to use");
    expect(text).toContain("default");
    expect(text).toContain("Your changes have been kept.");
  });
  expect(screen.getByRole("button", { name: "Go to what needs fixing" })).toBeTruthy();

  expect(successToasts()).toEqual([]);

  // Let other AIs take over again and re-save with the kept reason.
  fireEvent.change(after, { target: { value: "continue" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

  await waitFor(() => expect(successToasts()).toEqual(["Models saved"]));
  expect(bodies).toHaveLength(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the model order controls show availability and mark only the order being edited as unsaved", async () => {
  mockModelsApi({
    coordinatorAvailable: false,
    onSet: () => answer({ rows: [], hidden: [], changeId: "unused" }),
  });

  await act(async () => { await activateLocale("en"); });
  await openModelsTab();

  const defaultHeading = screen.getByRole("button", { name: "Edit \"Default for owners and members\"" });
  const coordinatorHeading = screen.getByRole("button", { name: "Edit \"Coordinator\"" });
  expect(defaultHeading.textContent).toContain("opus(high)");
  expect(coordinatorHeading.textContent).toContain("No model available");

  // Edit only the default and collapse it: Unsaved appears only on it, not on the coordinator.
  fireEvent.click(defaultHeading);
  fireEvent.change(screen.getByRole("combobox", { name: "How long to use it" }), { target: { value: "temporary" } });
  fireEvent.click(defaultHeading);

  expect(defaultHeading.textContent).toContain("Unsaved");
  expect(coordinatorHeading.textContent).not.toContain("Unsaved");
  expect(coordinatorHeading.textContent).toContain("No model available");
});

test("a saved custom order stays in the editor until the new version can be read", async () => {
  const key = modelOrderKey(null, "W1");
  const version = rowView(key, 5, {
    prefix: [{ agent: "claude", values: { model: "opus", effort: "high" } }], preferTo: [],
  });
  let written = false;
  let reloadStarted = false;
  let releaseReload!: () => void;
  const reload = new Promise<void>(resolve => { releaseReload = resolve; });
  mockModelsApi({
    addedOrders: async () => {
      if (!written) return [];
      reloadStarted = true;
      await reload;
      return [version];
    },
    onSet: () => {
      written = true;
      return answer({ rows: [{ key, latestVersion: 1, activeVersion: 5 }], changeId: "saved" });
    },
  });

  await act(async () => { await activateLocale("en"); });
  await openModelsTab();
  const order = screen.getByRole<HTMLButtonElement>("button", { name: "Edit \"Build\"" });
  fireEvent.click(order);
  fireEvent.click(screen.getByRole("button", { name: "Set custom order" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Change reason (optional)" }), { target: { value: "Set Build order" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  try {
    await waitFor(() => expect(reloadStarted).toBe(true));
    expect(order.matches(":disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Set custom order" })).toBeNull();
  } finally {
    await act(async () => { releaseReload(); });
  }

  await waitFor(() => expect(order.matches(":disabled")).toBe(false));
  expect(order.getAttribute("aria-expanded")).toBe("true");
  expect(screen.queryByRole("button", { name: "Set custom order" })).toBeNull();
});

test("reload after a row ID conflict keeps new parents, children, and the reason together", async () => {
  let next = "W2";
  const bodies: Array<{ changes: Array<{ key: ModelRuleKey; content?: unknown }> }> = [];
  mockModelsApi({
    nextWork: () => next,
    onSet: (body) => {
      bodies.push(body);
      if (bodies.length > 1) return answer({ rows: [], hidden: [], changeId: "saved" });
      next = "W3";
      return problemResponse("conflict", "New row IDs changed", { kind: "model_row_allocation", nextWork: next });
    },
  });
  await act(async () => { await activateLocale("en"); });
  await openModelsTab();
  const add = () => screen.getByRole("button", { name: "Add work" });
  const name = () => screen.getByRole("textbox", { name: "Name of the work" });
  fireEvent.click(add());
  fireEvent.change(name(), { target: { value: "Publish" } });
  fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
  fireEvent.click(screen.getByRole("button", { name: "Add work inside" }));
  const names = screen.getAllByRole("textbox", { name: "Name of the work" });
  fireEvent.change(names.at(-1)!, { target: { value: "Release notes" } });
  fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
  const reason = screen.getByRole("textbox", { name: "Change reason (optional)" });
  fireEvent.change(reason, { target: { value: "Add a publication workflow" } });
  const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  fireEvent.click(save);
  expect((await screen.findByRole("alert")).textContent).toContain("other work was added elsewhere");
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Reload settings" }));
  await waitFor(() => expect(save.disabled).toBe(false));
  expect((reason as HTMLInputElement).value).toBe("Add a publication workflow");
  fireEvent.click(save);
  await waitFor(() => expect(bodies).toHaveLength(2));
  expect(bodies[1]?.changes).toMatchObject([
    { key: { work: "W3" }, content: { name: "Publish", parent: null } },
    { key: { work: "W4" }, content: { name: "Release notes", parent: "W3" } },
  ]);
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

test("a sibling name already in use is explained before adding, or on refusal if the sibling was unseen", async () => {
  const onSet = vi.fn(() => problemResponse("invalid_input", "A sibling row already has this name", {
    kind: "duplicate_work_name",
    row: { kind: "row", project: PROJECT_TASK, work: "W3" },
  }));
  mockModelsApi({ onSet });
  await act(async () => { await activateLocale("en"); });
  await openModelsTab();

  fireEvent.click(screen.getByRole("button", { name: "Add work" }));
  const input = screen.getByRole("textbox", { name: "Name of the work" });
  const add = screen.getByRole<HTMLButtonElement>("button", { name: /^Add$/ });
  fireEvent.change(input, { target: { value: " Build " } });
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByRole("alert").textContent).toContain("already uses this name");
  expect(add.disabled).toBe(true);
  expect(onSet).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: "Analysis" } });
  expect(add.disabled).toBe(false);
  // Saving would drop a name not added yet: it goes to the field instead.
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(onSet).not.toHaveBeenCalled();
  fireEvent.click(add);
  fireEvent.change(screen.getByRole("textbox", { name: "Change reason (optional)" }), { target: { value: "Add an analysis workflow" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  const refusal = (await screen.findByRole("alert")).textContent;
  expect(refusal).toContain("Analysis");
  expect(refusal).toContain("Alpha");
  expect(onSet).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Edit \"Analysis\"" })).toBeTruthy();
});

test("the model settings lead to their change history", async () => {
  mockModelsApi({ onSet: () => answer({ rows: [], hidden: [], changeId: "unused" }) });
  await act(async () => { await activateLocale("en"); });
  await openModelsTab();
  expect(screen.getByRole("button", { name: "Model assignment history" }).dataset.modelChangeHistory).toBeDefined();
  expect(document.body.textContent).not.toContain("Not used");
});

test("a project's row says what it overrides and goes back to it without opening", async () => {
  const bodies: { changes: Array<{ key: ModelRuleKey; content?: unknown }> }[] = [];
  const globalOrder = rowView(modelOrderKey(null, "W1"), 8, {
    prefix: [{ agent: "claude", values: { model: "opus", effort: "low" } }], preferTo: [],
  });
  const local = rowView({ kind: "row", project: PROJECT_TASK, work: "W5" }, 9, { name: "Alpha only", description: "", parent: null, deleted: false });
  mockModelsApi({
    addedOrders: async () => [globalOrder, local],
    onSet: (body) => { bodies.push(body); return answer({ rows: [], hidden: [], changeId: "saved" }); },
  });
  await act(async () => { await activateLocale("en"); });
  const actions = document.body.appendChild(document.createElement("div"));
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), project({ id: PROJECT_TASK, title: "Alpha" })] }))}>
    <ModelSettings project={PROJECT_TASK} actions={actions} />
  </TestWorkspace>);
  const open = await screen.findByRole("button", { name: 'Edit "Build"' });
  const row = open.closest<HTMLElement>("[data-model-row]")!;
  const origin = () => row.querySelector("[data-setting-origin]")!.textContent;
  expect(origin()).toContain("Overridden Global: opus(low)");

  // What the row says has the same room open and closed, and that of the saved words until a save.
  const head = () => row.querySelector("[data-setting-origin]")!.outerHTML + open.querySelector("span")!.outerHTML;
  const closed = head();
  fireEvent.click(open);
  expect(open.getAttribute("aria-expanded")).toBe("true");
  expect(head()).toBe(closed);
  fireEvent.click(open);

  fireEvent.click(within(row).getByRole("button", { name: 'Reset "Build" to its inherited value' }));
  expect(row.querySelector("[data-setting-origin] > .invisible")!.textContent).toContain("Overridden Global: opus(low)");
  expect(origin()).toContain("Resets on save");
  expect(open.textContent).toContain("Unsaved");
  expect(open.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(within(row).getByRole("button", { name: "Undo" }));
  expect(origin()).toContain("Overridden Global: opus(low)");

  const only = screen.getByRole("button", { name: 'Edit "Alpha only"' }).closest<HTMLElement>("[data-model-row]")!;
  expect(only.querySelector("[data-setting-origin]")!.textContent).toBe("Work only in this project");
  expect(only.querySelector("[data-setting-reset]")).toBeNull();
  expect(screen.getByRole("button", { name: 'Edit "Default for owners and members"' }).closest("[data-model-row]")!.querySelector("[data-setting-origin]")).toBeNull();

  fireEvent.click(within(row).getByRole("button", { name: 'Reset "Build" to its inherited value' }));
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]!.changes).toMatchObject([{ key: modelOrderKey(PROJECT_TASK, "W1"), content: { cleared: true } }]);
  actions.remove();
});

test("a row on the order of a project above names that project in full, and keeps its room when it gets one of its own", async () => {
  const parent = "Alpha, the project whose name takes more than one line on a phone";
  const above = rowView(modelOrderKey(PROJECT_TASK, "W1"), 8, { prefix: [{ agent: "claude", values: { model: "sonnet", effort: "high" } }], preferTo: [] });
  mockModelsApi({ addedOrders: async () => [above], onSet: () => answer({ rows: [], hidden: [], changeId: "unused" }) });
  await act(async () => { await activateLocale("en"); });
  const actions = document.body.appendChild(document.createElement("div"));
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), project({ id: PROJECT_TASK, title: parent }), project({ id: "P9", title: "Beta", parentId: PROJECT_TASK })] }))}>
    <ModelSettings project="P9" actions={actions} />
  </TestWorkspace>);
  const open = await screen.findByRole("button", { name: 'Edit "Build"' });
  const row = open.closest<HTMLElement>("[data-model-row]")!;
  const origin = () => row.querySelector<HTMLElement>("[data-setting-origin]")!;
  expect(origin().dataset.settingOrigin).toBe("inherited");
  expect(origin().lastElementChild!.textContent).toBe(`Value from ${parent}`);
  expect(origin().querySelector(".truncate")).toBeNull();

  fireEvent.click(open);
  expect(origin().querySelector(".truncate")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: i18n.getFixedT("en", "panels")("models.override") }));
  expect(origin().dataset.settingOrigin).toBe("own");
  expect(origin().querySelector(".invisible")!.textContent).toBe(`Value from ${parent}`);
  expect(origin().querySelector(".truncate")).not.toBeNull();
  actions.remove();
});

test("a project's row tells what differs, not only the AIs' names, and names what is only this project's", async () => {
  const ai = (model: string, effort: string) => ({ agent: "claude", values: { model, effort } });
  const order = (scope: string | null, work: string, id: number, prefix: unknown[], target: { kind: "folder"; folder: string } | null = null) =>
    rowView(modelOrderKey(scope, work, target), id, { prefix, preferTo: [] } as never);
  const row = (work: string, id: number, name: string) => rowView({ kind: "row", project: null, work }, id, { name, description: "", parent: null, deleted: false });
  const ended = { ...order(PROJECT_TASK, "W8", 26, [ai("opus", "low")]), activeVersion: null, active: null };
  ended.latest = { ...ended.latest!, state: "temporary", expiresAt: "2026-12-18T00:00:00Z" } as never;
  mockModelsApi({
    addedOrders: async () => [
      row("W5", 11, "Fallback"), order(null, "W5", 12, [ai("opus", "low"), ai("sonnet", "low"), "stop"]), order(PROJECT_TASK, "W5", 13, [ai("opus", "low"), ai("sonnet", "high"), "stop"]),
      row("W6", 14, "Stops"), order(null, "W6", 15, [ai("opus", "low")]), order(PROJECT_TASK, "W6", 16, [ai("opus", "low"), "stop"]),
      row("W7", 17, "Equal"), order(null, "W7", 18, [ai("opus", "low"), "stop"]), order(PROJECT_TASK, "W7", 19, [ai("opus", "low"), "stop"]),
      row("W8", 20, "Ended"), order(null, "W8", 21, [ai("opus", "high")]), ended,
      order(PROJECT_TASK, "W8", 22, [ai("sonnet", "low")], { kind: "folder", folder: "Screens" }),
    ],
    onSet: () => answer({ rows: [], hidden: [], changeId: "unused" }),
  });
  await act(async () => { await activateLocale("en"); });
  const actions = document.body.appendChild(document.createElement("div"));
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), project({ id: PROJECT_TASK, title: "Alpha" })] }))}>
    <ModelSettings project={PROJECT_TASK} actions={actions} />
  </TestWorkspace>);
  await screen.findByRole("button", { name: 'Edit "Fallback"' });
  const origin = (name: string) => screen.getByRole("button", { name: `Edit "${name}"` }).closest("[data-model-row]")!.querySelector("[data-setting-origin]")?.textContent;
  expect(origin("Fallback")).toContain("Overridden Global: opus(low), if unavailable: sonnet(low)");
  expect(origin("Stops")).toMatch(/Global: opus\(low\).*\(other settings differ\)/);
  expect(origin("Equal")).toContain("Same as global");
  expect(origin("Screens")).toBe("Assignment only in this project");

  // Its temporary order is over: the row shows the global one, and only the panel can clear what is left.
  expect(origin("Ended")).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: 'Edit "Ended"' }));
  expect(screen.getByRole("button", { name: i18n.getFixedT("en", "panels")("models.clearNamed", { name: "Ended" }) })).not.toBeNull();
  actions.remove();
});

test.each([
  { refused: "a work row in use", detail: { kind: "work_in_use", work: "W1", overrides: [{ kind: "order", project: PROJECT_TASK, work: "W1", coordinator: false, target: null }] },
    says: ['Cannot delete "Build"', "Projects with overrides: Alpha"], button: "Open project settings", opens: { kind: "project", project: PROJECT_TASK } },
  { refused: "a model turned off since", detail: { kind: "unavailable_models", models: [{ agent: "codex" }] },
    says: ["unavailable now: codex"], button: "Open agent settings", opens: { kind: "settings", tab: "ai" } },
  { refused: "an order of a work row deleted since", detail: { key: modelOrderKey(PROJECT_TASK, "W3"), detail: { kind: "work_in_use", work: "W3", orders: [modelOrderKey(PROJECT_TASK, "W3")] } },
    says: ['"Build" has been deleted', "Deleted work"], button: "Open model assignment", opens: { kind: "settings", tab: "models" } },
  { refused: "a name a project below has taken", detail: { key: buildRow, detail: { kind: "duplicate_work_name", row: { kind: "row", project: PROJECT_TASK, work: "W9" } } },
    says: ['"Billing" is already used in Alpha', "Rename the existing one"], button: "Open project settings", opens: { kind: "project", project: PROJECT_TASK } },
  { refused: "a name the workspace has taken", detail: { key: { kind: "row", project: PROJECT_TASK, work: "W9" }, detail: { kind: "duplicate_work_name", row: buildRow } },
    says: ['"Build" is already used in Global', "Rename the existing one"], button: "Open model assignment", opens: { kind: "settings", tab: "models" } },
])("undoing a change says why it cannot go back and leads to what to change: $refused", async ({ detail, says, button, opens }) => {
  const entry: HistoryRestorePlan["items"][number]["entry"] = {
    seq: 7, at: Date.parse(NOW), target: { kind: "model-rule", id: modelRuleId(buildRow) }, project: null, title: "Build", action: "created",
    actor: "user", task: null, taskTitle: null, madeBy: null, writers: [], minor: false, workCopy: null, git: null, files: null,
    fileNames: [], changes: null, unread: null, check: null, reason: null,
  };
  const plan: HistoryRestorePlan = { request: { seq: 7, mode: "undo" }, token: "tok", git: [],
    items: [{ entry, changes: [], status: "ready", expected: 7 }] };
  const billing = rowView({ kind: "row", project: PROJECT_TASK, work: "W9" }, 9, { name: "Billing", description: "", parent: null, deleted: false });
  const models = mockModelsApi({ deleted: true, addedOrders: async scope => scope === PROJECT_TASK ? [billing] : [], onSet: vi.fn() }).getMockImplementation()!;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url).includes("/api/change-history/restore-plan")) return answer(plan);
    if (String(url).includes("/api/change-history/restore")) return problemResponse("invalid_input", "Refused", detail);
    return models(url, init);
  });
  await act(async () => { await activateLocale("en"); });
  useDialogStore.setState(useDialogStore.getInitialState());
  const onClose = vi.fn();
  const data = screenData(tree({ tasks: [dto(), project({ id: PROJECT_TASK, title: "Alpha" })] }));
  render(<TestWorkspace data={data}><RestoreDrawer request={plan.request} anchorEntry={entry} onClose={onClose} onOpenView={vi.fn()} /></TestWorkspace>);
  const submit = await screen.findByRole<HTMLButtonElement>("button", { name: /1 setting/i });
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  const alert = await screen.findByRole("alert");
  await waitFor(() => { for (const text of says) expect(alert.textContent).toContain(text); });
  fireEvent.click(within(alert).getByRole("button", { name: button }));
  expect(onClose).toHaveBeenCalled();
  expect(useDialogStore.getState().settings).toMatchObject(opens);
});

test("closing a row keeps its name unfolded while it folds away, and opening it again starts folded", async () => {
  mockModelsApi({ onSet: vi.fn() });
  await act(async () => { await activateLocale("en"); });
  await openModelsTab();
  const heading = screen.getByRole("button", { name: 'Edit "Build"' });
  fireEvent.click(heading);
  const fold = screen.getByRole("button", { name: "Name and purpose" });
  fireEvent.click(fold);
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(heading);
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(heading);
  expect(screen.getByRole("button", { name: "Name and purpose" }).getAttribute("aria-expanded")).toBe("false");
});
