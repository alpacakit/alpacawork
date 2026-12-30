import { scopedAnswer } from "./scoped-fixture";
import { useDialogStore } from "../src/state/dialog-store";
import { problemResponse } from './problem';
import { queryClient } from '../src/data/query-client';
import { resources } from '../src/data/resources';
import { test, expect, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { parse } from "yaml";
import { DEFAULT_LIMITS } from "@alpacawork/contract";
import { checkAgentsText } from "@alpacawork/contract/config-yaml";
import { i18n } from "@alpacawork/i18n";
import { Problem, errorBody } from "@alpacawork/core";
import { parseAgentsSettings } from "@alpacawork/backend/test-dist/agents-settings.js";
import type { ControlTaskDTO } from "@alpacawork/contract/control";
import { SettingsDialog } from "./settings-fixture";
import { Toaster } from "../src/components/ui/toaster";
import { intentKey, useWriteIntentStore } from "../src/data/write-intent";
import { TestWorkspace, dto, project, screenData, serverSettingsFixture, tree, viewsOf, PROJECT_TASK } from "./fixtures";
import { setupForms, errorToasts, successToasts, clearToasts, refusal, answer, deferred } from "./forms-fixture";

setupForms();

/**
 * Server settings: this PC's config.yaml read when the dialog opens and saved through config/set. A project's own
 * settings are the project dialog's (project-settings.test.tsx).
 */
const OPEN = "c".repeat(64), LATEST = "d".repeat(64), SAVED_1 = "1".repeat(64), SAVED_2 = "2".repeat(64);

const CLAUDE = `  # hand-written note
  claude:
    params:
      model: [opus, sonnet]
      effort: [high, low]
`;
const AGENTS = `agents:\n${CLAUDE}`;

/** The fixture's project Task with this goal (its body) at this hash. */
const goal = (body: string, hash: string): ControlTaskDTO => project({ body, hash });
/** The project's view as `task/view` answers it. */
const goalView = (body: string, hash: string) => viewsOf(tree({ tasks: [dto(), goal(body, hash)] })).find((view) => view.task.id === PROJECT_TASK);
const serverSettings = (hash = OPEN) => serverSettingsFixture({ hash, agentsText: AGENTS, agents: checkAgentsText(AGENTS).agents!,
  modelRoots: { tasks: { latestVersion: 1, activeVersion: 10 }, coordinator: { latestVersion: 1, activeVersion: 11 } },
  aiStack: [{ agent: 'claude', values: { model: 'opus', effort: 'high' } }], coordinatorAiStack: [{ agent: 'claude', values: { model: 'opus', effort: 'low' } }] });

/** The refusal serve gives for this agents block, as its error envelope. */
const configRefusal = (agents: string) => {
  try { parseAgentsSettings(agents); throw new Error("Expected a config refusal"); }
  catch (error) {
    if (!(error instanceof Problem)) throw error;
    return new Response(JSON.stringify(errorBody(error)), { status: error.status });
  }
};

function serverFetch(saves: (Response | Error | Promise<Response>)[], reads: unknown[] = [serverSettings()], roots: Response[] = []) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (url: unknown) => {
    const next = <T,>(list: T[]) => (list.length > 1 ? list.shift() : list[0]) as T;
    // The agents' checks read config/get too; only the settings' own reads take from the list.
    if (String(url).includes("/api/commands/config/inspect")) return answer(serverSettings());
    if (String(url).includes("/api/commands/config/get")) {
      const read = await next(reads);
      if (read instanceof Error) throw read;
      return read instanceof Response ? read.clone() : answer(read);
    }
    if (String(url).includes("/api/task/view")) return answer(goalView("# Goal\n", OPEN));
    // Settings read the update status; it is no save.
    if (String(url).includes("/api/update/status")) return answer({ kind: "unmanaged" });
    if (String(url).includes("/api/commands/scoped-settings/get")) return answer(scopedAnswer(null));
    if (String(url).includes("/api/telemetry/status")) return answer({ state: "blocked", blockedBy: "test", id: null, digest: null });
    if (String(url).includes("/api/environment-file")) return answer({ path: "/fixture-home/.config/alpacawork/env", state: "absent", applied: 0, skipped: [] });
    if (String(url).includes("/api/commands/model/rules/set")) return (next(roots) ?? refusal(409)).clone();
    if (!String(url).includes("/api/commands/config/set")) throw new Error(`Unexpected settings request: ${String(url)}`);
    const value = await next(saves);
    if (value instanceof Error) throw value;
    return value.clone();
  });
}

const saveCalls = (fetcher: ReturnType<typeof vi.spyOn>) =>
  fetcher.mock.calls.filter(([url]: unknown[]) => String(url).includes("/api/commands/config/set"));

const saveBody = (fetcher: ReturnType<typeof vi.spyOn>, index = 0) => JSON.parse(String((saveCalls(fetcher)[index]?.[1] as RequestInit).body));

/** The project's own saves (its title, goal or extracts) through task update. */
const updateCalls = (fetcher: ReturnType<typeof vi.spyOn>) =>
  fetcher.mock.calls.filter(([url]: unknown[]) => String(url).includes("/api/commands/task/update"));

/** The save in the foot of the tab shown (AI's, or the one in General's Advanced options). */
const save = () => screen.getByRole("button", { name: /^Save$/ }) as HTMLButtonElement;
/** Whether there is anything to save: with nothing changed the foot is not drawn, and a drawn Save may be held. */
const savable = () => screen.queryByRole<HTMLButtonElement>("button", { name: /^Save$/ })?.disabled === false;

const configKey = resources.serverSettings("/fixture").queryKey;
const serverWorkspace = () => screenData(tree({ tasks: [dto(), goal("# Goal\n", OPEN)] }));
const renderServer = (data = serverWorkspace(), tab: "general" | "ai" = "ai") => {
  useDialogStore.getState().open("settings", { tab });
  return render(<TestWorkspace data={data}><SettingsDialog /><Toaster /></TestWorkspace>);
};

/** The screen after its read replaces the workspace fixture's cached defaults. */
const openServer = async (tab: "general" | "ai" = "ai") => {
  const view = renderServer(undefined, tab);
  await waitFor(() => expect(queryClient.getQueryState(configKey)?.fetchStatus).toBe("idle"));
  if (tab === "general") {
    openAdvanced();
    return view;
  }
  await waitFor(() => expect(document.getElementById("server-agents")).toBeTruthy());
  // The agents' cards open closed; the tests edit claude's values where there is a claude.
  const expand = screen.queryByRole("button", { name: "Expand claude" });
  if (expand) fireEvent.click(expand);
  return view;
};

const parallel = () => screen.getByLabelText("Max concurrent runs") as HTMLInputElement;

/** General's Advanced options, where the limits stand. */
const limitsFold = () => document.getElementById("server-advanced")!.querySelector<HTMLButtonElement>(":scope > button")!;
const limitsOpen = () => limitsFold().getAttribute("aria-expanded") === "true";
/** The tab shown: a save row's messages stand in both tabs that show the draft. */
const shown = () => within(screen.getByRole("region", { name: "Settings" }));

/** claude's hand-kept models, and one added as a person would. */
const listedModels = () => Array.from(document.querySelectorAll<HTMLElement>('[data-agent-name="claude"] [data-model]'), row => row.dataset.model);
const addModel = (name: string) => {
  const field = screen.getByRole("textbox", { name: "Add a model" });
  fireEvent.change(field, { target: { value: name } });
  fireEvent.keyDown(field, { key: "Enter" });
};
const openLaunch = () => fireEvent.click(screen.getByRole("button", { name: "Launch settings" }));
const effortField = () => screen.getByRole("textbox", { name: "Available values for effort" }) as HTMLTextAreaElement;

test("a model with no required value stays editable while the initial model uses a launchable choice", async () => {
  const agentsText = `agents:
  pi:
    params: { model: [alpha, beta], effort: [high] }
    options:
      base: ${'a'.repeat(64)}
      start: --model {model} --thinking {effort} -o {result}
      resume: --model {model} --thinking {effort} -o {result} --session {session}
    initialModel: alpha
    models: { alpha: { off: [high] } }
`;
  serverFetch([], [{ ...serverSettings(), agentsText, agents: checkAgentsText(agentsText).agents!, aiStack: [], coordinatorAiStack: [] }]);
  await openServer();
  fireEvent.click(screen.getByRole("button", { name: "Expand pi" }));
  const initial = screen.getByRole<HTMLSelectElement>("combobox", { name: "Model selected first" });
  expect(initial.value).toBe("beta");
  expect(Array.from(initial.options, option => option.value)).toEqual(["beta"]);
  fireEvent.click(screen.getByRole("button", { name: "Expand alpha" }));
  const row = screen.getByRole("button", { name: "Collapse alpha" });
  const restore = await within(row.closest<HTMLElement>("[data-model]")!).findByRole("checkbox", { name: "high" });
  expect(restore).toHaveProperty("checked", false);
  fireEvent.click(restore);
  expect(Array.from(initial.options, option => option.value)).toEqual(["alpha", "beta"]);
  expect(initial.value).toBe("alpha");
});

test.each([
  { edited: false, automatic: true },
  { edited: true, automatic: false },
])("cached settings keep the right focus and save baseline (edited: $edited, automatic: $automatic)", async ({ edited, automatic }) => {
  let finishRead!: (value: Response) => void;
  const pending = new Promise<Response>(finish => { finishRead = finish; });
  const codex = "  codex:\n    params:\n      model: [gpt-6.2-sol, gpt-6.1-terra]\n";
  const settings = (hash: string, reordered = false) => {
    const base = serverSettings(hash);
    if (!automatic) return base;
    const agentsText = `agents:\n${reordered ? codex + CLAUDE : CLAUDE + codex}`;
    return { ...base, agentsText, agents: checkAgentsText(agentsText).agents!, aiStack: [], coordinatorAiStack: [] };
  };
  queryClient.setQueryData(configKey, settings(OPEN));
  const fetcher = serverFetch([refusal(409)], [pending]);
  renderServer(undefined, "general");
  openAdvanced();
  expect(savable()).toBe(false);
  expect(parallel().value).toBe(String(DEFAULT_LIMITS.parallel));
  parallel().focus();
  if (edited) fireEvent.change(parallel(), { target: { value: "7" } });

  await act(async () => finishRead(answer({ ...settings(LATEST, true), limits: { ...DEFAULT_LIMITS, parallel: 6 } })));
  await waitFor(() => expect(queryClient.getQueryData(configKey)).toMatchObject({ hash: LATEST }));
  if (!edited) {
    await waitFor(() => expect(parallel().value).toBe("6"));
    expect(document.activeElement).toBe(parallel());
    fireEvent.change(parallel(), { target: { value: "7" } });
  }
  expect(parallel().value).toBe("7");
  fireEvent.click(save());
  await shown().findByRole("button", { name: "Load the latest" });
  expect(saveBody(fetcher).expectedConfigHash).toBe(edited ? OPEN : LATEST);
});

test("a server save sends edited agent values with comments and limits, and the next save uses the returned hash", async () => {
  const fetcher = serverFetch([answer(serverSettings(SAVED_1)), answer(serverSettings(SAVED_2))]);
  await openServer();
  expect(listedModels()).toEqual(["opus", "sonnet"]);
  expect(savable()).toBe(false);
  addModel("temporary-model");
  expect(listedModels()).toEqual(["opus", "sonnet", "temporary-model"]);
  fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
  expect(listedModels()).toEqual(["opus", "sonnet"]);
  expect(savable()).toBe(false);
  showTab("General");
  expect(limitsOpen()).toBe(false);
  openAdvanced();
  fireEvent.change(parallel(), { target: { value: "4" } });
  showTab("Agents");
  addModel("new-model");
  act(() => useDialogStore.getState().close());
  const confirmation = await screen.findByRole("dialog", { name: "Discard unsaved changes?" });
  fireEvent.click(within(confirmation).getByRole("button", { name: "Keep editing" }));
  fireEvent.click(save());
  await waitFor(() => expect(document.querySelector("[data-settings-foot] [role=status]")?.textContent).toBe("Saved"));
  const first = saveBody(fetcher);
  expect(first.expectedConfigHash).toBe(OPEN);
  expect(parse(first.agents).agents.claude.params.model).toEqual(["opus", "sonnet", "new-model"]);
  expect(first.agents).toContain("# hand-written note");
  expect(parse(first.config)).toMatchObject({ limits: { parallel: 4 } });
  expect(parse(first.config).agents).toBeUndefined();
  expect(updateCalls(fetcher)).toHaveLength(0);
  expect(successToasts()).toEqual([i18n.t("panels:settings.server.saved")]);
  clearToasts();
  showTab("General");
  fireEvent.change(parallel(), { target: { value: "5" } });
  await waitFor(() => expect(savable()).toBe(true));
  fireEvent.click(save());
  await waitFor(() => expect(successToasts()).toEqual([i18n.t("panels:settings.server.advancedSaved")]));
  expect(saveBody(fetcher, 1).expectedConfigHash).toBe(SAVED_1);
});

test("invalid agent values in a collapsed card block saving, open and focus the row, and can be corrected there", async () => {
  const fetcher = serverFetch([answer(serverSettings(SAVED_1))]);
  await openServer();
  openLaunch();
  fireEvent.change(effortField(), { target: { value: 'high,,low' } });
  openLaunch();
  fireEvent.click(screen.getByRole('button', { name: 'Collapse claude' }));
  fireEvent.click(save());
  await waitFor(() => expect(document.activeElement).toBe(effortField()));
  expect(effortField().getAttribute('aria-invalid')).toBe('true');
  expect(saveCalls(fetcher)).toHaveLength(0);
  fireEvent.change(effortField(), { target: { value: 'low, high' } });
  await waitFor(() => expect(effortField().getAttribute('aria-invalid')).toBe('false'));
  fireEvent.click(save());
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(1));
  expect(parse(saveBody(fetcher).agents).agents.claude.params.effort).toEqual(['low', 'high']);
});

test("a relative command serve refuses is shown under that agent's command field, not as a config.yaml error", async () => {
  const fetcher = serverFetch([configRefusal("agents:\n  claude:\n    command: codex\n")]);
  await openServer();
  openLaunch();
  const card = document.querySelector<HTMLElement>('[data-agent-name="claude"]')!;
  const executable = within(card).getByRole('textbox', { name: i18n.t('agentSettings.executable', { ns: 'panels' }) }) as HTMLTextAreaElement;
  fireEvent.change(executable, { target: { value: 'codex' } });
  fireEvent.click(save());
  await waitFor(() => expect(executable.getAttribute('aria-invalid')).toBe('true'));
  expect(within(card).getByText(i18n.t('agentSettings.errors.invalidCommand', { ns: 'panels' }))).toBeTruthy();
  expect(document.querySelector('[data-agents-refused]')).toBeNull();
  expect(saveCalls(fetcher)).toHaveLength(1);
});

test("an agent value refused on a save from General, before the Agents tab was ever shown, takes the eye to it there", async () => {
  // A value the screen itself finds wrong, already in the file: saving anything refuses it.
  const fetcher = serverFetch([], [{ ...serverSettings(), agentsText: "agents:\n  claude:\n    adapter: codex\n" }]);
  useDialogStore.getState().open("settings", { tab: "general" });
  render(<TestWorkspace data={serverWorkspace()}><SettingsDialog /><Toaster /></TestWorkspace>);
  await waitFor(() => expect(queryClient.getQueryState(configKey)?.fetchStatus).toBe("idle"));
  await waitFor(() => expect(document.getElementById("server-limits")).toBeTruthy());
  fireEvent.change(parallel(), { target: { value: "3" } });
  fireEvent.click(save());
  await waitFor(() => expect(screen.getByRole("tab", { name: "Agents", selected: true })).toBeTruthy());
  await waitFor(() => expect(document.activeElement?.closest('[data-agent-name="claude"]')).toBeTruthy());
  expect(saveCalls(fetcher)).toHaveLength(0);
});

test("a broken YAML read and a limit below its minimum block saving without dropping the source", async () => {
  const fetcher = serverFetch([answer(serverSettings())], [{ ...serverSettings(), agentsText: 'agents:\n  codex: *missing\n' }]);
  await openServer("general");
  fireEvent.change(parallel(), { target: { value: '0' } });
  showTab("Agents");
  fireEvent.click(save());
  expect(await screen.findByText('Use a whole number of at least 1')).toBeTruthy();
  expect(screen.getByText('Cannot read agents in config.yaml. Fix the file, then choose "Load the latest".')).toBeTruthy();
  expect(saveCalls(fetcher)).toHaveLength(0);
});

test("a server 409 keeps the draft blocked until loading the latest succeeds", async () => {
  const reads = [answer(serverSettings()), new TypeError("No answer")];
  const fetcher = serverFetch([refusal(409), answer(serverSettings(SAVED_1))], reads);
  await openServer("general");
  fireEvent.change(parallel(), { target: { value: "3" } });
  showTab("Agents");
  fireEvent.click(save());
  await shown().findByText(/Another change conflicts with this one/);
  expect(savable()).toBe(false);
  expect(errorToasts()).toEqual([]);
  const reload = screen.getByRole("button", { name: "Load the latest" });
  fireEvent.click(reload);
  const footer = document.querySelector<HTMLElement>("[data-settings-foot]")!;
  await waitFor(() => expect(footer.querySelector("[data-read-failure]")).toBeTruthy());
  expect(within(shown().getByRole("tabpanel", { name: "Agents" })).queryByRole("button", { name: "Retry" })).toBeNull();
  expect(within(footer).getAllByRole("button", { name: "Load the latest" })).toEqual([reload]);
  expect(parallel().value).toBe("3");
  expect(savable()).toBe(false);
  expect(reload.matches(":disabled")).toBe(false);
  reads.splice(0, reads.length, answer({ ...serverSettings(LATEST), limits: { ...DEFAULT_LIMITS, parallel: 6 } }));
  fireEvent.click(reload);
  await waitFor(() => expect(parallel().value).toBe("6"));
  fireEvent.change(parallel(), { target: { value: "7" } });
  fireEvent.click(save());
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(2));
  expect(saveBody(fetcher, 1).expectedConfigHash).toBe(LATEST);
});

test("loading server settings again leaves changes typed while the read was pending", async () => {
  let resolve!: (response: Response) => void;
  const pending = new Promise<Response>(finish => { resolve = finish; });
  const latest = answer({ ...serverSettings(LATEST), limits: { ...DEFAULT_LIMITS, parallel: 6 } });
  serverFetch([refusal(409)], [serverSettings(), pending, latest]);
  await openServer();
  showTab("General");
  openAdvanced();
  fireEvent.change(parallel(), { target: { value: "3" } });
  fireEvent.click(save());
  const reread = await shown().findByRole("button", { name: "Load the latest" }) as HTMLButtonElement;
  fireEvent.click(reread);
  await waitFor(() => expect(reread.disabled).toBe(true));
  expect(parallel().matches(":disabled")).toBe(false);
  fireEvent.change(parallel(), { target: { value: "4" } });
  await act(async () => resolve(latest));
  await waitFor(() => expect(reread.disabled).toBe(false));
  expect(parallel().value).toBe("4");
  expect(savable()).toBe(false);
  fireEvent.click(reread);
  await waitFor(() => expect(parallel().value).toBe("6"));
});

test.each([503, 0] as const)("a server save with an unconfirmed answer (%s) keeps its draft and offers a check before another save", async (status) => {
  const fetcher = serverFetch([status ? refusal(status) : new TypeError("No answer")]);
  await openServer("general");
  fireEvent.change(parallel(), { target: { value: "3" } });
  fireEvent.click(save());
  await shown().findByRole("button", { name: "Check save result" });
  expect(useWriteIntentStore.getState().entries[intentKey("/fixture", "server-settings", null)]?.status).toBe("unconfirmed");
  expect(savable()).toBe(false);
  expect(parallel().value).toBe("3");
  fireEvent.click(save());
  expect(saveCalls(fetcher)).toHaveLength(1);
  expect(errorToasts()).toEqual([]);
  expect(successToasts()).toEqual([]);
});

test("a failed initial read can be retried while a prior save still needs confirmation", async () => {
  const reads = [answer(serverSettings())];
  const checkAnswer = deferred();
  const fetcher = serverFetch([refusal(503), checkAnswer.promise], reads);
  const { unmount } = await openServer("general");
  fireEvent.change(parallel(), { target: { value: "3" } });
  fireEvent.click(save());
  await shown().findByRole("button", { name: "Check save result" });
  unmount();

  reads[0] = answer({ ...serverSettings(), hash: null,
    error: { code: "invalid_input", retry: "fix", message: "Cannot read YAML",
      reason: { kind: "config_invalid", path: "config.yaml", issues: [] } } });
  const data = serverWorkspace();
  renderServer({ ...data, seed: () => {
    data.seed();
    // A page reload retains the save attempt, but starts without a settings response.
    queryClient.removeQueries({ queryKey: configKey });
  } });
  const panel = shown().getByRole("tabpanel", { name: "Agents" });
  const retry = await within(panel).findByRole("button", { name: "Retry" });

  reads[0] = answer(serverSettings(LATEST));
  fireEvent.click(retry);
  await shown().findByRole("button", { name: "Check save result" });
  expect(saveCalls(fetcher)).toHaveLength(1);
  expect(savable()).toBe(false);

  showTab("General");
  const check = shown().getByRole("button", { name: "Check save result" });
  fireEvent.click(check);
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(2));
  expect((saveCalls(fetcher)[1]![1] as RequestInit).body).toBe((saveCalls(fetcher)[0]![1] as RequestInit).body);
  expect(shown().getByRole("button", { name: "Check save result" })).toBe(check);
  expect(check.matches(":disabled")).toBe(true);
  const saved = { ...serverSettings(SAVED_1), limits: { ...DEFAULT_LIMITS, parallel: 3 } };
  reads[0] = answer(saved);
  expect(successToasts()).toEqual([]);
  await act(async () => checkAnswer.answer(answer(saved)));
  await waitFor(() => expect(shown().queryByRole("button", { name: "Check save result" })).toBeNull());
  // The page that checked no longer holds which part the save changed.
  expect(successToasts()).toEqual([i18n.t("panels:settings.server.saved")]);
});

test("other server refusals appear in the form and can resend", async () => {
  const fetcher = serverFetch([refusal(400), answer(serverSettings(SAVED_1))]);
  await openServer("general");
  fireEvent.change(parallel(), { target: { value: "3" } });
  fireEvent.click(save());
  await shown().findByText("Check the input.");
  expect(shown().queryByText(/Server refusal/)).toBeNull();
  expect(errorToasts()).toEqual([]);
  expect(savable()).toBe(true);
  fireEvent.click(save());
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(2));
  expect(parse(saveBody(fetcher, 1).config).limits.parallel).toBe(3);
});

test('attachment limit: default, invalid 501 and save 80 MiB', async () => {
  const fetcher = serverFetch([answer({ ...serverSettings(SAVED_1), limits: { ...DEFAULT_LIMITS, attachment_mib: 80 } })]);
  await openServer("general");
  const field = document.getElementById('limit-attachment_mib') as HTMLInputElement;
  expect(field.value).toBe('50');
  // Saved from the Agents tab, the refused limit is shown where it stands: General, its fold open, the field focused.
  fireEvent.change(field, { target: { value: '501' } });
  fireEvent.click(limitsFold());
  showTab('Agents');
  fireEvent.click(save());
  await screen.findByText('Use a whole number from 1 to 500');
  expect(screen.getByRole('tab', { name: 'General', selected: true })).toBeTruthy();
  expect(limitsOpen()).toBe(true);
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(saveCalls(fetcher)).toHaveLength(0);
  fireEvent.change(field, { target: { value: '80' } }); fireEvent.click(save());
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(1));
  expect(parse(saveBody(fetcher).config).limits.attachment_mib).toBe(80);
  await waitFor(() => expect(document.querySelector('[data-settings-foot] [role=status]')?.textContent).toBe('Saved'));
});

/** The foot of the tab shown, and a tab chosen as a person would. */
const shownFoot = () => within(document.querySelector<HTMLElement>("[data-settings-foot]")!);
const showTab = (name: string) => fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0, ctrlKey: false });
const openAdvanced = () => { if (!limitsOpen()) fireEvent.click(limitsFold()); };

test("a tab named in an introduction opens like the tab itself, asking first when a draft would be lost", async () => {
  serverFetch([]);
  await openServer();
  fireEvent.click(screen.getByRole("button", { name: "Model assignment" }));
  expect(screen.getByRole("tab", { name: "Model assignment", selected: true })).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Agents" }));
  expect(screen.getByRole("tab", { name: "Agents", selected: true })).toBeTruthy();
  showTab("General");
  openAdvanced();
  fireEvent.change(parallel(), { target: { value: "3" } });
  showTab("Agents");
  fireEvent.click(screen.getByRole("button", { name: "Model assignment" }));
  expect(await screen.findByRole("dialog", { name: "Discard unsaved changes?" })).toBeTruthy();
});

test('while a save is out, departure waits for the answer and the next save sends the returned hash', async () => {
  let answerFirst!: (response: Response) => void;
  const fetcher = serverFetch([new Promise<Response>(resolve => { answerFirst = resolve; }), answer(serverSettings(SAVED_2))]);
  await openServer();
  addModel("new-model");
  fireEvent.click(save());
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(1));
  showTab('General');
  openAdvanced();
  expect(parallel().matches(':disabled')).toBe(true);
  showTab('Notifications');
  expect(screen.getByRole('tab', { name: 'General', selected: true })).toBeTruthy();
  expect(screen.queryByRole('dialog', { name: 'Discard unsaved changes?' })).toBeNull();
  expect((shownFoot().getByRole('button', { name: 'Discard changes' }) as HTMLButtonElement).disabled).toBe(true);
  answerFirst(answer(serverSettings(SAVED_1)));
  await waitFor(() => expect(shownFoot().getByRole('status').textContent).toBe('Saved'));
  expect(parallel().matches(':disabled')).toBe(false);
  fireEvent.change(parallel(), { target: { value: '3' } });
  await waitFor(() => expect(savable()).toBe(true));
  fireEvent.click(save());
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(2));
  expect(saveBody(fetcher, 1).expectedConfigHash).toBe(SAVED_1);
});

test('loading latest after a lost server save preserves an actual restore refusal and the typed draft, then permits a distinct new save', async () => {
  const fetcher = serverFetch([refusal(503), problemResponse('restore_changed'), answer(serverSettings(SAVED_1))]);
  await openServer("general");
  fireEvent.change(parallel(), { target: { value: '3' } }); fireEvent.click(save());
  const key = intentKey('/fixture', 'server-settings', null);
  await waitFor(() => expect(useWriteIntentStore.getState().entries[key]?.status).toBe('unconfirmed'));
  const original = useWriteIntentStore.getState().entries[key]!;
  expect(screen.queryByRole("button", { name: "Load the latest" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check save result" }));
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(2));
  await waitFor(() => expect(useWriteIntentStore.getState().entries[key]?.status).toBe('refused'));
  expect(useWriteIntentStore.getState().entries[key]).toMatchObject({ operationId: original.operationId, payload: original.payload, failure: { code: 'restore_changed' } });
  expect(parallel().value).toBe('3');
  await shown().findByText(/This earlier operation is no longer available after a recovery or update/);
  await waitFor(() => expect(savable()).toBe(true));
  fireEvent.click(save());
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(3));
  const calls = saveCalls(fetcher), headers = calls.map((call: unknown[]) => new Headers((call[1] as RequestInit).headers));
  expect(calls[1]![1]?.body).toBe(calls[0]![1]?.body);
  expect([...headers[1]!]).toEqual([...headers[0]!]);
  expect(headers[2]!.get('X-Alpacawork-Op-Id')).not.toBe(original.operationId);
});

test('a server form check refused by storage keeps its input and original attempt and removes the unavailable check', async () => {
  const fetcher = serverFetch([refusal(503)]);
  await openServer("general"); fireEvent.change(parallel(), { target: { value: '3' } }); fireEvent.click(save());
  const key = intentKey('/fixture', 'server-settings', null);
  await waitFor(() => expect(useWriteIntentStore.getState().entries[key]?.status).toBe('unconfirmed'));
  const original = useWriteIntentStore.getState().entries[key]!;
  const bytes = sessionStorage.getItem('alpacawork-write-intents-v5');
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('synthetic full storage'); });
  fireEvent.click(screen.getByRole("button", { name: "Check save result" }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Check save result' })).toBeNull());
  expect(saveCalls(fetcher)).toHaveLength(1); expect(useWriteIntentStore.getState().entries[key]).toBe(original);
  expect(sessionStorage.getItem('alpacawork-write-intents-v5')).toBe(bytes); expect(parallel().value).toBe('3');
});
