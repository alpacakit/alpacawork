import { useDialogStore } from "../src/state/dialog-store";
import { problemResponse } from './problem';
import { queryClient } from '../src/data/query-client';
import { receiveFullIndex, resources } from '../src/data/resources';
import { indexOf } from './fixtures';
import { test, expect, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { parse } from "yaml";
import { adapterCatalog, DEFAULT_LIMITS } from "@alpacawork/contract";
import { checkAgentsText } from "@alpacawork/contract/config-yaml";
import { i18n } from "@alpacawork/i18n";
import { Problem, errorBody } from "@alpacawork/core";
import { parseAgentsSettings } from "@alpacawork/backend/test-dist/agents-settings.js";
import type { ControlTaskDTO } from "@alpacawork/contract/control";
import { SettingsDialog } from "./settings-fixture";
import { Toaster } from "../src/components/ui/toaster";
import { intentKey, useWriteIntentStore } from "../src/data/write-intent";
import { TestWorkspace, dto, project, screenData, tree, viewsOf, PROJECT_TASK } from "./fixtures";
import { setupForms, errorToasts, refusal, answer, written, deferred } from "./forms-fixture";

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
const serverSettings = (hash = OPEN) => ({ hash, agentsText: AGENTS, agents: checkAgentsText(AGENTS).agents!, catalog: adapterCatalog(), limits: { ...DEFAULT_LIMITS },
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
    if (String(url).includes("/api/telemetry/status")) return answer({ state: "blocked", blockedBy: "test", digest: null });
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

const updateBody = (fetcher: ReturnType<typeof vi.spyOn>, index = 0) => JSON.parse(String((updateCalls(fetcher)[index]?.[1] as RequestInit).body));

/** The save in the foot of the tab shown (AI's, or the one in General's Advanced options). */
const save = () => screen.getByRole("button", { name: /^Save$/ }) as HTMLButtonElement;

const configKey = resources.serverSettings("/fixture").queryKey;
const serverWorkspace = () => screenData(tree({ tasks: [dto(), goal("# Goal\n", OPEN)] }));
const renderServer = (data = serverWorkspace()) => {
  useDialogStore.getState().open("settings", { tab: "ai" });
  return render(<TestWorkspace data={data}><SettingsDialog /><Toaster /></TestWorkspace>);
};

/** The screen after its read replaces the workspace fixture's cached defaults. */
const openServer = async () => {
  const view = renderServer();
  await waitFor(() => expect(queryClient.getQueryState(configKey)?.fetchStatus).toBe("idle"));
  await waitFor(() => expect(document.getElementById("server-limits")).toBeTruthy());
  // The agents' cards open closed; the tests edit claude's values where there is a claude.
  const expand = screen.queryByRole("button", { name: "Expand claude" });
  if (expand) fireEvent.click(expand);
  return view;
};

const parallel = () => screen.getByLabelText("Max concurrent runs") as HTMLInputElement;

/** General's Advanced options, where the limits stand. */
const limitsFold = () => document.getElementById("server-advanced") as HTMLDetailsElement;
/** The tab shown: a save row's messages stand in both tabs that show the draft. */
const shown = () => within(screen.getByRole("dialog", { name: "Settings" }));

const agentsField = () => screen.getByRole("textbox", { name: "Available values for model" }) as HTMLTextAreaElement;

test.each([
  { edited: false, automatic: false },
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
  renderServer();
  expect(save().disabled).toBe(true);
  expect(parallel().value).toBe(String(DEFAULT_LIMITS.parallel));
  const model = () => document.querySelector<HTMLSelectElement>(
    `[data-ai-stack="tasks"] [data-ai-stack-row="${automatic ? "codex" : "claude"}"] [data-ai-stack-choice="model"] select`
  )!;
  model().focus();
  if (edited) fireEvent.change(parallel(), { target: { value: "7" } });

  await act(async () => finishRead(answer({ ...settings(LATEST, true), limits: { ...DEFAULT_LIMITS, parallel: 6 } })));
  await waitFor(() => expect(queryClient.getQueryData(configKey)).toMatchObject({ hash: LATEST }));
  if (!edited) {
    await waitFor(() => expect(parallel().value).toBe("6"));
    expect(document.activeElement).toBe(model());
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
  expect(limitsFold().open).toBe(false);
  expect(agentsField().value).toBe("opus, sonnet");
  expect(save().disabled).toBe(true);
  fireEvent.change(agentsField(), { target: { value: 'temporary-model' } });
  fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
  expect(agentsField().value).toBe('opus, sonnet');
  expect(save().disabled).toBe(true);
  const typed = "opus, sonnet, new-model";
  fireEvent.change(parallel(), { target: { value: "4" } });
  fireEvent.change(agentsField(), { target: { value: typed } });
  fireEvent.click(save());
  await waitFor(() => expect(document.querySelector("[data-settings-foot] [role=status]")?.textContent).toBe("Saved"));
  const first = saveBody(fetcher);
  expect(first.expectedConfigHash).toBe(OPEN);
  expect(parse(first.agents).agents.claude.params.model).toEqual(["opus", "sonnet", "new-model"]);
  expect(first.agents).toContain("# hand-written note");
  expect(parse(first.config)).toMatchObject({ limits: { parallel: 4 } });
  expect(parse(first.config).agents).toBeUndefined();
  expect(updateCalls(fetcher)).toHaveLength(0);
  fireEvent.change(parallel(), { target: { value: "5" } });
  await waitFor(() => expect(save().disabled).toBe(false));
  fireEvent.click(save());
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(2));
  expect(saveBody(fetcher, 1).expectedConfigHash).toBe(SAVED_1);
});

test("invalid agent values in a collapsed card block saving, open and focus the row, and can be corrected there", async () => {
  const fetcher = serverFetch([answer(serverSettings(SAVED_1))]);
  await openServer();
  fireEvent.change(agentsField(), { target: { value: 'opus,,sonnet' } });
  fireEvent.click(screen.getByRole('button', { name: 'Collapse claude' }));
  fireEvent.click(save());
  await waitFor(() => expect(document.activeElement).toBe(agentsField()));
  expect(agentsField().getAttribute('aria-invalid')).toBe('true');
  expect(saveCalls(fetcher)).toHaveLength(0);
  fireEvent.change(agentsField(), { target: { value: 'sonnet, opus' } });
  await waitFor(() => expect(agentsField().getAttribute('aria-invalid')).toBe('false'));
  fireEvent.click(save());
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(1));
  expect(parse(saveBody(fetcher).agents).agents.claude.params.model).toEqual(['sonnet', 'opus']);
});

test("a relative command serve refuses is shown under that agent's command field, not as a config.yaml error", async () => {
  const fetcher = serverFetch([configRefusal("agents:\n  claude:\n    command: codex\n")]);
  await openServer();
  const card = document.querySelector<HTMLElement>('[data-agent-name="claude"]')!;
  const executable = within(card).getByRole('textbox', { name: i18n.t('agentSettings.executable', { ns: 'panels' }) }) as HTMLTextAreaElement;
  fireEvent.change(executable, { target: { value: 'codex' } });
  fireEvent.click(save());
  await waitFor(() => expect(executable.getAttribute('aria-invalid')).toBe('true'));
  expect(within(card).getByText(i18n.t('agentSettings.errors.invalidCommand', { ns: 'panels' }))).toBeTruthy();
  expect(document.querySelector('[data-agents-refused]')).toBeNull();
  expect(saveCalls(fetcher)).toHaveLength(1);
});

test("a save the AI stack refuses says why by the button and takes the eye to the row to fix", async () => {
  const fetcher = serverFetch([answer(serverSettings(SAVED_1))], [{ ...serverSettings(),
    aiStack: [{ agent: 'claude', values: { model: 'opus', effort: 'high' } }, { agent: 'gone', values: {} }] }]);
  await openServer();
  fireEvent.change(parallel(), { target: { value: "3" } });
  fireEvent.click(save());
  await waitFor(() => expect(document.querySelector('[data-ai-stack-refused]')).not.toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Fallback 1: Agent')));
  expect(saveCalls(fetcher)).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Remove Fallback 1' }));
  await waitFor(() => expect(document.querySelector('[data-ai-stack-refused]')).toBeNull());
  fireEvent.click(save());
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(1));
});

test("a broken YAML read and a limit below its minimum block saving without dropping the source", async () => {
  const fetcher = serverFetch([answer(serverSettings())], [{ ...serverSettings(), agentsText: 'agents:\n  codex: *missing\n' }]);
  await openServer();
  fireEvent.change(parallel(), { target: { value: '0' } });
  fireEvent.click(save());
  expect(await screen.findByText('Use a whole number of at least 1')).toBeTruthy();
  expect(screen.getByText('Cannot read agents in config.yaml. Fix the file, then choose “Load the latest”.')).toBeTruthy();
  expect(saveCalls(fetcher)).toHaveLength(0);
});

test("a server 409 keeps the draft blocked until loading the latest succeeds", async () => {
  const reads = [answer(serverSettings()), new TypeError("No answer")];
  const fetcher = serverFetch([refusal(409), answer(serverSettings(SAVED_1))], reads);
  await openServer();
  fireEvent.change(parallel(), { target: { value: "3" } });
  fireEvent.click(save());
  await shown().findByText(/Another change conflicts with this one/);
  expect(save().disabled).toBe(true);
  expect(errorToasts()).toEqual([]);
  const reload = screen.getByRole("button", { name: "Load the latest" });
  fireEvent.click(reload);
  const footer = document.querySelector<HTMLElement>("[data-settings-foot]")!;
  await waitFor(() => expect(footer.querySelector("[data-read-failure]")).toBeTruthy());
  expect(within(shown().getByRole("tabpanel", { name: "AI" })).queryByRole("button", { name: "Retry" })).toBeNull();
  expect(within(footer).getAllByRole("button", { name: "Load the latest" })).toEqual([reload]);
  expect(parallel().value).toBe("3");
  expect(save().disabled).toBe(true);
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
  expect(save().disabled).toBe(true);
  fireEvent.click(reread);
  await waitFor(() => expect(parallel().value).toBe("6"));
});

test.each([503, 0] as const)("a server save with an unconfirmed answer (%s) keeps its draft and offers a check before another save", async (status) => {
  const fetcher = serverFetch([status ? refusal(status) : new TypeError("No answer")]);
  await openServer();
  fireEvent.change(parallel(), { target: { value: "3" } });
  fireEvent.click(save());
  await shown().findByRole("button", { name: "Check save result" });
  expect(useWriteIntentStore.getState().entries[intentKey("/fixture", "server-settings", null)]?.status).toBe("unconfirmed");
  expect(save().disabled).toBe(true);
  expect(parallel().value).toBe("3");
  fireEvent.click(save());
  expect(saveCalls(fetcher)).toHaveLength(1);
  expect(errorToasts()).toEqual([]);
});

test("a failed initial read can be retried while a prior save still needs confirmation", async () => {
  const reads = [answer(serverSettings())];
  const checkAnswer = deferred();
  const fetcher = serverFetch([refusal(503), checkAnswer.promise], reads);
  const { unmount } = await openServer();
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
  const panel = shown().getByRole("tabpanel", { name: "AI" });
  const retry = await within(panel).findByRole("button", { name: "Retry" });

  reads[0] = answer(serverSettings(LATEST));
  fireEvent.click(retry);
  await shown().findByRole("button", { name: "Check save result" });
  expect(saveCalls(fetcher)).toHaveLength(1);
  expect(save().disabled).toBe(true);

  showTab("General");
  const check = shown().getByRole("button", { name: "Check save result" });
  fireEvent.click(check);
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(2));
  expect((saveCalls(fetcher)[1]![1] as RequestInit).body).toBe((saveCalls(fetcher)[0]![1] as RequestInit).body);
  expect(shown().getByRole("button", { name: "Check save result" })).toBe(check);
  expect(check.matches(":disabled")).toBe(true);
  const saved = { ...serverSettings(SAVED_1), limits: { ...DEFAULT_LIMITS, parallel: 3 } };
  reads[0] = answer(saved);
  await act(async () => checkAnswer.answer(answer(saved)));
  await waitFor(() => expect(shown().queryByRole("button", { name: "Check save result" })).toBeNull());
});

test("other server refusals appear in the form and can resend", async () => {
  const fetcher = serverFetch([refusal(400), answer(serverSettings(SAVED_1))]);
  await openServer();
  fireEvent.change(parallel(), { target: { value: "3" } });
  fireEvent.click(save());
  await shown().findByText("Check the input.");
  expect(shown().queryByText(/Server refusal/)).toBeNull();
  expect(errorToasts()).toEqual([]);
  expect(save().disabled).toBe(false);
  fireEvent.click(save());
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(2));
  expect(parse(saveBody(fetcher, 1).config).limits.parallel).toBe(3);
});

test('attachment limit: default, invalid 501 and save 80 MiB', async () => {
  const fetcher = serverFetch([answer({ ...serverSettings(SAVED_1), limits: { ...DEFAULT_LIMITS, attachment_mib: 80 } })]);
  await openServer();
  const field = document.getElementById('limit-attachment_mib') as HTMLInputElement;
  expect(field.value).toBe('50');
  // Saved from the AI tab, the refused limit is shown where it stands: General, its fold open, the field focused.
  fireEvent.click(screen.getByRole('tab', { name: 'AI' }));
  fireEvent.change(field, { target: { value: '501' } }); fireEvent.click(save());
  await screen.findByText('Use a whole number from 1 to 500');
  expect(screen.getByRole('tab', { name: 'General', selected: true })).toBeTruthy();
  expect(limitsFold().open).toBe(true);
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
const openAdvanced = () => { fireEvent.click(limitsFold().querySelector('summary')!); if (!limitsFold().open) { limitsFold().open = true; fireEvent(limitsFold(), new Event('toggle')); } };
/** serve refusing a save for the field it names. */
test('AI and Advanced options share a draft and can be saved together', async () => {
  const fetcher = serverFetch([answer(serverSettings(SAVED_1))]);
  await openServer();
  fireEvent.change(agentsField(), { target: { value: 'opus, sonnet, new-model' } });
  expect(shownFoot().getByRole('status').textContent).toBe('Unsaved changes (AI)');
  showTab('General');
  openAdvanced();
  expect(shownFoot().getByRole('status').textContent).toBe('Unsaved changes (AI)');
  fireEvent.change(parallel(), { target: { value: '3' } });
  expect(shownFoot().getByRole('status').textContent).toBe('Unsaved changes (AI, General → Advanced options)');
  showTab('AI');
  expect(agentsField().value).toBe('opus, sonnet, new-model');
  fireEvent.click(save());
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(1));
  const body = saveBody(fetcher);
  expect(parse(body.config).limits.parallel).toBe(3);
  expect(parse(body.agents).agents.claude.params.model).toEqual(['opus', 'sonnet', 'new-model']);
  await waitFor(() => expect(shownFoot().getByRole('status').textContent).toBe('Saved'));
});

test('while a save is out, departure waits for the answer and the next save sends the returned hash', async () => {
  let answerFirst!: (response: Response) => void;
  const fetcher = serverFetch([new Promise<Response>(resolve => { answerFirst = resolve; }), answer(serverSettings(SAVED_2))]);
  await openServer();
  fireEvent.change(agentsField(), { target: { value: 'opus, sonnet, new-model' } });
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
  await waitFor(() => expect(save().disabled).toBe(false));
  fireEvent.click(save());
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(2));
  expect(saveBody(fetcher, 1).expectedConfigHash).toBe(SAVED_1);
});

test('when the order save fails, the saved configuration stays active and the order edit is kept', async () => {
  const original = serverSettings();
  const expired = { ...original, modelRoots: { ...original.modelRoots, tasks: { latestVersion: 2, activeVersion: 10 } } };
  const installed = { ...expired, hash: SAVED_1, limits: { ...DEFAULT_LIMITS, parallel: 3 } };
  const fetcher = serverFetch([answer(installed)], [original, installed], [refusal(409)]);
  await openServer();
  await act(async () => {
    queryClient.setQueryData(configKey, expired);
    // React Query notifies the form on the next scheduler turn.
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  });
  const model = screen.getAllByLabelText('Primary: Model')[0] as HTMLSelectElement;
  fireEvent.change(model, { target: { value: 'sonnet' } });
  fireEvent.change(parallel(), { target: { value: '3' } });
  fireEvent.click(save());
  await screen.findByText('Configuration saved. The AI order could not be saved.');
  const requests = fetcher.mock.calls.filter(([url]) => String(url).includes('/api/commands/model/rules/set') || String(url).includes('/api/commands/config/set'));
  expect(requests.map(([url]) => new URL(String(url), window.location.href).pathname)).toEqual(['/api/commands/config/set', '/api/commands/model/rules/set']);
  const order = JSON.parse(String((requests[1]?.[1] as RequestInit).body));
  expect(order.changes[0]).toMatchObject({ expectedVersion: 2, expectedActiveVersion: 10, prefix: [{ agent: 'claude', values: { model: 'sonnet' } }] });
  expect((screen.getAllByLabelText('Primary: Model')[0] as HTMLSelectElement).value).toBe('sonnet');
  expect(queryClient.getQueryData(configKey)).toMatchObject({ hash: SAVED_1 });
  expect(parallel().value).toBe('3');
});

test('loading latest after a lost server save preserves an actual restore refusal and the typed draft, then permits a distinct new save', async () => {
  const fetcher = serverFetch([refusal(503), problemResponse('restore_changed'), answer(serverSettings(SAVED_1))]);
  await openServer();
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
  await waitFor(() => expect(save().disabled).toBe(false));
  fireEvent.click(save());
  await waitFor(() => expect(saveCalls(fetcher)).toHaveLength(3));
  const calls = saveCalls(fetcher), headers = calls.map((call: unknown[]) => new Headers((call[1] as RequestInit).headers));
  expect(calls[1]![1]?.body).toBe(calls[0]![1]?.body);
  expect([...headers[1]!]).toEqual([...headers[0]!]);
  expect(headers[2]!.get('X-Alpacawork-Op-Id')).not.toBe(original.operationId);
});

test('a server form check refused by storage keeps its input and original attempt and removes the unavailable check', async () => {
  const fetcher = serverFetch([refusal(503)]);
  await openServer(); fireEvent.change(parallel(), { target: { value: '3' } }); fireEvent.click(save());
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
