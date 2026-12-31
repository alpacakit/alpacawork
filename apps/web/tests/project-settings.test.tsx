import { problemResponse } from './problem';
import { queryClient } from '../src/data/query-client';
import { receiveFullIndex } from '../src/data/resources';
import { test, expect, vi, onTestFinished } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { adapterCatalog, DEFAULT_LIMITS, DEFAULT_SCHEMA, PROJECT_SCHEMA } from "@alpacawork/contract";
import type { ControlTaskDTO } from "@alpacawork/contract/control";
import { ProjectDialog } from "./settings-fixture";
import { ProjectStep } from "../src/features/setup/ProjectStep";
import { SettingsHost } from "../src/features/shell/DialogHost";
import { Workbench } from "../src/features/shell/Workbench";
import { ProjectMenu } from "../src/features/chrome/ProjectMenu";
import { Toaster } from "../src/components/ui/toaster";
import { intentKey, useWriteIntentStore } from "../src/data/write-intent";
import { useDialogStore } from "../src/state/dialog-store";
import { useViewStore } from "../src/state/view-store";
import { TestWorkspace, dto, fieldList, headOf, narrowScreen, indexOf, project, screenData, tree, viewsOf, PROJECT_TASK } from "./fixtures";
import { setupForms, refusal, answer, written, successToasts } from "./forms-fixture";
import { policyServer } from "./policy-fixture";
import { scopedAnswer, scopedServer } from "./scoped-fixture";

setupForms();

/**
 * A project's settings: the project dialog edits its Task's title, colour and values, saved with one task
 * update, and its code location on this PC, saved after it only when it changed. The settings dialog keeps this PC's
 * config.yaml and nothing of a project.
 */
const OPEN = "c".repeat(64), LATEST = "d".repeat(64), SAVED_1 = "1".repeat(64);
const COLOR = "#39659b";

/** The fixture's project Task with this goal (its body) at this hash. */
const goal = (body: string, hash: string, more: Partial<ControlTaskDTO> = {}): ControlTaskDTO => project({ body, hash, ...more });
/** The project's view as the server gives it: its own summary, whatever its Tasks use. */
const goalView = (body: string, hash: string, more: Partial<ControlTaskDTO> = {}) => {
  const view = viewsOf(tree({ tasks: [dto(), goal(body, hash, more)] })).find((each) => each.task.id === PROJECT_TASK)!;
  return { ...view, values: { ...view.values, fields: [...PROJECT_SCHEMA], from: null } };
};
/** field get at the project: the fields its Tasks use. */
const tasksSchema = () => ({ task: PROJECT_TASK, from: null, fields: [...DEFAULT_SCHEMA], version: "v".repeat(64), schema: {} });
const serverSettings = (hash = OPEN) => ({ hash, agentsText: "agents: {}\n", agents: {}, catalog: adapterCatalog(), limits: { ...DEFAULT_LIMITS } });

const updateCalls = (fetcher: ReturnType<typeof vi.spyOn>) =>
  fetcher.mock.calls.filter(([url]: unknown[]) => String(url).includes("/api/commands/task/update"));
const updateBody = (fetcher: ReturnType<typeof vi.spyOn>, index = 0) => JSON.parse(String((updateCalls(fetcher)[index]?.[1] as RequestInit).body));
const configCalls = (fetcher: ReturnType<typeof vi.spyOn>) =>
  fetcher.mock.calls.filter(([url]: unknown[]) => String(url).includes("/api/commands/config/set"));

/** The project settings' save action. */
const save = () => within(document.querySelector<HTMLElement>("[data-project-save]")!).getByRole("button", { name: "Save" }) as HTMLButtonElement;
const body = () => document.getElementById("project-summary") as HTMLTextAreaElement;
const policy = () => document.getElementById("project-policy") as HTMLTextAreaElement;
/** The policy is a row that opens its box. */
const openPolicy = () => fireEvent.click(screen.getByRole("button", { name: "Expand Text" }));
const reasonField = () => document.getElementById("project-reason") as HTMLInputElement | null;

function serve(updates: (Response | (() => Response))[], view = () => goalView("# Goal\n", OPEN)) {
  const scoped = scopedServer(), policies = policyServer();
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (url: unknown, init?: RequestInit) => {
    if (String(url).includes("/api/commands/config/get")) return answer(serverSettings());
    if (String(url).includes("/api/commands/field/list")) return answer(fieldList());
    if (String(url).includes("/api/commands/field/get")) return answer(tasksSchema());
    const settings = scoped.reply(url, init) ?? policies.reply(url, init);
    if (settings) return settings;
    if (String(url).includes("/api/task/view")) return answer(view());
    if (String(url).includes("/api/commands/task/update")) {
      const next = updates.length > 1 ? updates.shift()! : updates[0]!;
      return (typeof next === "function" ? next() : next).clone();
    }
    return refusal(404);
  });
  return Object.assign(fetcher, { scoped, policies });
}

const openProject = async () => {
  useDialogStore.getState().openProject(PROJECT_TASK);
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), goal("# Goal\n", OPEN)] }))}><ProjectDialog /><Toaster /></TestWorkspace>);
  await waitFor(() => expect(body()?.value).toBe("# Goal"));
};

test("name, colour and summary are saved with one task update, the policy against its own revision; config.yaml is not written", async () => {
  const fetcher = serve([written(goal("# My goal\n", SAVED_1, { title: "Launch Room" }))]);
  await openProject();
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "  Launch Room  " } });
  fireEvent.click(document.querySelector('#project-color [data-swatch="teal"]')!);
  fireEvent.change(body(), { target: { value: "# My goal\n" } });
  expect(reasonField()).toBeNull();
  openPolicy();
  fireEvent.change(policy(), { target: { value: "Ask first\n" } });
  expect(reasonField()).not.toBeNull();
  fireEvent.change(reasonField()!, { target: { value: "  Align the goal  " } });
  expect(save().disabled).toBe(false);
  fireEvent.click(save());
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(1));
  expect(updateBody(fetcher)).toEqual({ task: PROJECT_TASK, title: "Launch Room", color: "#31c8c9", values: { project_summary: "# My goal\n" }, expectedTaskHash: OPEN });
  await waitFor(() => expect(fetcher.policies.sets).toEqual([{ project: PROJECT_TASK, text: "Ask first\n", expectedRevision: 0, reason: "Align the goal" }]));
  expect(configCalls(fetcher)).toHaveLength(0);
  await screen.findByText("Saved");
  expect(policy().value).toBe("Ask first");
  expect(reasonField()).toBeNull();
});

test("the context's fields say what context is for, from the mark beside their heading", async () => {
  serve([refusal(404)]);
  await openProject();
  const section = within(await screen.findByRole("region", { name: "Context" }));
  // The app's standard list is not announced; one of the project's own is, until it is reset.
  const origin = () => section.queryByText("Overridden")?.closest("[data-setting-origin]");
  expect(origin()).toBeFalsy();
  fireEvent.click(section.getAllByRole("button", { name: "Down" })[0]!);
  expect(origin()?.textContent).toContain("Order changed");
  fireEvent.click(section.getAllByRole("button", { name: "Up" })[1]!);
  expect(origin()?.textContent).toContain("Same fields");
  fireEvent.click(section.getByRole("button", { name: 'Reset "Context" to its inherited value' }));
  expect(origin()).toBeFalsy();
  fireEvent.click(section.getByRole("button", { name: "About context" }));
  expect(await screen.findByText("Task owner")).toBeTruthy();
});

test("initial setup can save a project policy with a blank reason", async () => {
  const fetcher = serve([refusal(404)], () => goalView("", OPEN));
  const onFinish = vi.fn(async () => {});
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), goal("", OPEN)] }))}>
    <ProjectStep projectId={PROJECT_TASK} onFinish={onFinish} />
  </TestWorkspace>);
  const typed = await waitFor(() => {
    const field = document.getElementById("project-policy") as HTMLTextAreaElement | null;
    expect(field?.value).toBe("");
    expect(field?.matches(":disabled")).toBe(false);
    return field!;
  });
  expect(document.getElementById("setup-project-reason")).toBeNull();
  fireEvent.change(typed, { target: { value: "# Setup policy\n" } });
  const reason = document.getElementById("setup-project-reason") as HTMLInputElement;
  const finish = document.querySelector<HTMLButtonElement>("[data-setup-finish]")!;
  expect(reason).not.toBeNull();
  expect(finish.disabled).toBe(false);
  fireEvent.click(finish);
  await waitFor(() => expect(fetcher.policies.sets).toEqual([{ project: PROJECT_TASK, text: "# Setup policy\n", expectedRevision: 0 }]));
  expect(updateCalls(fetcher)).toHaveLength(0);
  await waitFor(() => expect(onFinish).toHaveBeenCalled());
});

test("short name (alias) is saved, cleared to null when emptied, and refused above 12 characters", async () => {
  const aliased = goal("# Goal\n", SAVED_1, { settings: { color: COLOR, alias: "Launch" } });
  let saved = false;
  const fetcher = serve([() => { saved = true; return written(aliased); }, written(goal("# Goal\n", LATEST))],
    () => saved ? goalView("# Goal\n", SAVED_1, { settings: { color: COLOR, alias: "Launch" } }) : goalView("# Goal\n", OPEN));
  await openProject();
  const field = document.getElementById("project-alias") as HTMLInputElement;
  fireEvent.change(field, { target: { value: "x".repeat(13) } });
  fireEvent.click(save());
  await waitFor(() => expect(field.getAttribute("aria-invalid")).toBe("true"));
  expect(updateCalls(fetcher)).toHaveLength(0);
  fireEvent.change(field, { target: { value: "  Launch  " } });
  fireEvent.click(save());
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(1));
  expect(updateBody(fetcher)).toEqual({ task: PROJECT_TASK, alias: "Launch", expectedTaskHash: OPEN });
  await screen.findByText("Saved");
  receiveFullIndex(queryClient, { ...indexOf(tree({ tasks: [dto(), aliased] })), rev: 2 });
  await queryClient.refetchQueries();
  fireEvent.change(field, { target: { value: "   " } });
  await waitFor(() => expect(save().disabled).toBe(false));
  fireEvent.click(save());
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(2));
  expect(updateBody(fetcher, 1)).toEqual({ task: PROJECT_TASK, alias: null, expectedTaskHash: SAVED_1 });
});

test("the summary is saved as a value of its own, cleared when emptied, and one too long is refused before it is sent", async () => {
  const summary = { values: { project_summary: "Monthly closing" } }, summarised = goal("# Goal\n", SAVED_1, summary);
  let saved = false;
  const fetcher = serve([() => { saved = true; return written(summarised); }, written(goal("# Goal\n", LATEST))],
    () => saved ? goalView("# Goal\n", SAVED_1, summary) : goalView("# Goal\n", OPEN));
  await openProject();
  const field = document.getElementById("project-summary") as HTMLTextAreaElement;
  expect(reasonField()).toBeNull();
  fireEvent.change(field, { target: { value: "x".repeat(131) } });
  fireEvent.click(save());
  await waitFor(() => expect(field.getAttribute("aria-invalid")).toBe("true"));
  expect(updateCalls(fetcher)).toHaveLength(0);
  fireEvent.change(field, { target: { value: "Monthly closing" } });
  fireEvent.click(save());
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(1));
  expect(updateBody(fetcher)).toEqual({ task: PROJECT_TASK, values: { project_summary: "Monthly closing" }, expectedTaskHash: OPEN });
  await screen.findByText("Saved");
  // The feed brings the saved Task; the next save is read against it.
  receiveFullIndex(queryClient, { ...indexOf(tree({ tasks: [dto(), summarised] })), rev: 2 });
  await queryClient.refetchQueries();
  fireEvent.change(field, { target: { value: " " } });
  await waitFor(() => expect(save().disabled).toBe(false));
  fireEvent.click(save());
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(2));
  expect(updateBody(fetcher, 1)).toEqual({ task: PROJECT_TASK, values: { project_summary: null }, expectedTaskHash: SAVED_1 });
});

test("discarding clears an entered policy reason and a non-policy edit never asks for one", async () => {
  const fetcher = serve([written(goal("# Goal\n", SAVED_1, { title: "Renamed" }))]);
  await openProject();
  expect(reasonField()).toBeNull();
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
  expect(reasonField()).toBeNull();
  openPolicy();
  fireEvent.change(policy(), { target: { value: "# Changed\n" } });
  fireEvent.change(reasonField()!, { target: { value: "Temporary reason" } });
  fireEvent.click(within(document.querySelector<HTMLElement>("[data-project-save]")!).getByRole("button", { name: "Discard changes" }));
  await waitFor(() => expect(policy().value).toBe(""));
  expect(reasonField()).toBeNull();
  fireEvent.change(policy(), { target: { value: "# Changed again\n" } });
  expect(reasonField()?.value).toBe("");
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
  fireEvent.change(reasonField()!, { target: { value: "Write the new policy" } });
  fireEvent.click(save());
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(1));
  expect(updateBody(fetcher)).toEqual({
    task: PROJECT_TASK, title: "Renamed", expectedTaskHash: OPEN,
  });
  await waitFor(() => expect(fetcher.policies.sets).toEqual([{ project: PROJECT_TASK, text: "# Changed again\n", expectedRevision: 0, reason: "Write the new policy" }]));
});

test("a blank name cannot be saved", async () => {
  const fetcher = serve([written(goal("# Goal\n", SAVED_1))]);
  await openProject();
  const name = screen.getByLabelText("Name") as HTMLInputElement;
  fireEvent.change(name, { target: { value: " " } });
  fireEvent.click(save());
  await waitFor(() => expect(name.getAttribute("aria-invalid")).toBe("true"));
  expect(updateCalls(fetcher)).toHaveLength(0);
});

test("a refused code location says so on its own field while the Task's fields are saved", async () => {
  let saved = false;
  const fetcher = serve([refusal(400), () => { saved = true; return written(goal("# Goal\n", SAVED_1, { title: "Renamed" })); }],
    () => saved ? goalView("# Goal\n", SAVED_1)! : goalView("# Goal\n", OPEN)!);
  await openProject();
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
  fireEvent.change(document.getElementById("project-location")!, { target: { value: "/work/app" } });
  fireEvent.click(save());
  await screen.findByText("The working folder was not saved. The other fields were.");
  expect(updateCalls(fetcher)).toHaveLength(2);
  expect(updateBody(fetcher, 1)).toEqual({ task: PROJECT_TASK, title: "Renamed", expectedTaskHash: OPEN });
  // Only the location is still unsaved: the next save sends it alone, against the hash the Task's write answered.
  receiveFullIndex(queryClient, { ...indexOf(tree({ tasks: [dto(), goal("# Goal\n", SAVED_1, { title: "Renamed" })] })), rev: 2 });
  await queryClient.refetchQueries();
  await waitFor(() => expect(save().disabled).toBe(false));
  fireEvent.click(save());
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(3));
  expect(updateBody(fetcher, 2)).toEqual({ task: PROJECT_TASK, cwd: "/work/app", expectedTaskHash: SAVED_1 });
});

test("a goal changed elsewhere keeps the draft; Load the latest reads the project again", async () => {
  let latest = false;
  const fetcher = serve([refusal(409)], () => latest ? goalView("# Other\n", LATEST)! : goalView("# Goal\n", OPEN)!);
  await openProject();
  fireEvent.change(body(), { target: { value: "# My goal\n" } });
  fireEvent.click(save());
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(1));
  expect(body().value).toBe("# My goal\n");
  latest = true;
  receiveFullIndex(queryClient, { ...indexOf(tree({ tasks: [dto(), goal("# Other\n", LATEST)] })), rev: 2 });
  fireEvent.click(await screen.findByRole("button", { name: "Load the latest" }));
  await waitFor(() => expect(body().value).toBe("# Other"));
});

test("a policy whose save got no answer stays as typed and is saved again; one changed elsewhere is shown beside it and taken when asked", async () => {
  const fetcher = serve([refusal(404)]);
  await openProject();
  openPolicy();
  fireEvent.change(policy(), { target: { value: "Mine" } });
  fetcher.policies.lose = "before";
  // Pressed on another tab, the save not made comes back to the box that says why.
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Notifications" }));
  const seen = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  fireEvent.click(save());
  await screen.findByText(/could not be confirmed whether the policy was saved/);
  await waitFor(() => expect(save().disabled).toBe(false));
  expect(policy().value).toBe("Mine");
  await waitFor(() => expect(screen.getByRole("tab", { name: "Basics" }).getAttribute("aria-selected")).toBe("true"));
  await waitFor(() => expect(seen.mock.contexts).toContain(document.getElementById("project-policy-problem")));
  // Written, its answer lost: reading it back finds the words sent, so the save is done.
  fetcher.policies.lose = "after";
  fireEvent.click(save());
  await screen.findByText("Saved");
  fetcher.policies.write(PROJECT_TASK, "Theirs");
  fireEvent.change(policy(), { target: { value: "Mine again" } });
  await waitFor(() => expect(save().disabled).toBe(false));
  fireEvent.click(save());
  expect((await screen.findByRole("group", { name: "The policy as saved now" })).textContent).toBe("Theirs");
  expect(policy().value).toBe("Mine again");
  fireEvent.click(screen.getByRole("button", { name: "Discard what I typed and use the saved policy" }));
  await waitFor(() => expect(policy().value).toBe("Theirs"));
  expect(screen.queryByText(/changed elsewhere/)).toBeNull();
});

test("fields reordered elsewhere refuse the save; Load the latest shows the new order, not the one read before", async () => {
  let latest = false;
  const theirs = ["goal", "conclusion", "policy", "user_instructions", "remaining", "left_running", "decide", "notes"];
  const fetcher = serve([written(goal("# Goal\n", SAVED_1))], () => latest ? goalView("# Goal\n", LATEST) : goalView("# Goal\n", OPEN));
  fetcher.mockImplementation(async (url: unknown) => {
    if (String(url).includes("/api/commands/field/list")) return answer(fieldList());
    if (String(url).includes("/api/commands/field/get")) return answer(latest ? { ...tasksSchema(), from: PROJECT_TASK, fields: theirs } : tasksSchema());
    if (String(url).includes("/api/commands/scoped-settings/get")) return answer(scopedAnswer(PROJECT_TASK));
    if (String(url).includes("/api/commands/policy/list")) return policyServer().reply(url)!;
    // Someone set the project's fields after the dialog read them: the hash it sends is old.
    if (String(url).includes("/api/commands/field/use")) return refusal(409);
    if (String(url).includes("/api/task/view")) return answer(latest ? goalView("# Goal\n", LATEST) : goalView("# Goal\n", OPEN));
    return refusal(404);
  });
  await openProject();
  const order = () => [...document.querySelectorAll<HTMLElement>("[data-schema-field]")].map(row => row.dataset.schemaField);
  expect(order()).toEqual([...DEFAULT_SCHEMA]);
  const forbidden = within(document.querySelector<HTMLElement>('[data-schema-field="forbidden"]')!);
  fireEvent.click(forbidden.getByRole("button", { expanded: false }));
  fireEvent.click(forbidden.getByRole("button", { name: "Remove" }));
  fireEvent.click(save());
  await waitFor(() => expect(fetcher.mock.calls.some(([url]: unknown[]) => String(url).includes("/api/commands/field/use"))).toBe(true));
  latest = true;
  fireEvent.click(await screen.findByRole("button", { name: "Load the latest" }));
  await waitFor(() => expect(order()).toEqual(theirs));
});

test("an unconfirmed save is checked by sending the same operation again", async () => {
  const fetcher = serve([refusal(503), written(goal("# My goal\n", SAVED_1))]);
  await openProject();
  fireEvent.change(body(), { target: { value: "# My goal\n" } });
  fireEvent.click(save());
  await waitFor(() => expect(useWriteIntentStore.getState().entries[intentKey("/fixture", "project-settings", PROJECT_TASK)]?.status).toBe("unconfirmed"));
  expect(successToasts()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Check save result" }));
  await waitFor(() => expect(successToasts()).toEqual(["Project saved"]));
  expect(updateCalls(fetcher)).toHaveLength(2);
  const posts = updateCalls(fetcher);
  expect((posts[0]![1] as RequestInit).body).toBe((posts[1]![1] as RequestInit).body);
  expect(new Headers((posts[0]![1] as RequestInit).headers).get("X-Alpacawork-Op-Id"))
    .toBe(new Headers((posts[1]![1] as RequestInit).headers).get("X-Alpacawork-Op-Id"));
});

test("fields are moved and taken out in place, a system field cannot be, and their order is saved before the values", async () => {
  const fetcher = serve([written(goal("# Goal\n", SAVED_1))]);
  fetcher.mockImplementation(async (url: unknown) => {
    if (String(url).includes("/api/commands/field/list")) return answer(fieldList());
    if (String(url).includes("/api/commands/field/get")) return answer(tasksSchema());
    if (String(url).includes("/api/commands/scoped-settings/get")) return answer(scopedAnswer(PROJECT_TASK));
    if (String(url).includes("/api/commands/policy/list")) return policyServer().reply(url)!;
    if (String(url).includes("/api/commands/field/use")) return answer({ task: headOf(project({ hash: LATEST })) });
    if (String(url).includes("/api/task/view")) return answer(goalView("# Goal\n", OPEN));
    if (String(url).includes("/api/commands/task/update")) return written(goal("# Better\n", SAVED_1));
    return refusal(404);
  });
  await openProject();
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-schema-field="${id}"]`)!;
  const unfold = (id: string) => fireEvent.click(within(row(id)).getByRole("button", { expanded: false }));
  unfold("notes");
  expect(within(row("notes")).queryByRole("button", { name: "Remove" })).toBeNull();
  fireEvent.click(within(row("goal")).getByRole("button", { name: "Down" }));
  unfold("forbidden");
  fireEvent.click(within(row("forbidden")).getByRole("button", { name: "Remove" }));
  fireEvent.change(body(), { target: { value: "# Better" } });
  fireEvent.click(save());
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(1));
  const writes = fetcher.mock.calls.map(([url]: unknown[]) => String(url)).filter((url: string) => /field\/use|task\/update/.test(url));
  expect(writes.map((url: string) => url.replace(/^.*\/api\//, ""))).toEqual(["commands/field/use", "commands/task/update"]);
  const sent = JSON.parse(String((fetcher.mock.calls.find(([url]: unknown[]) => String(url).includes("/api/commands/field/use"))![1] as RequestInit).body));
  expect(sent).toEqual({ task: PROJECT_TASK, fields: ["policy", "goal", "user_instructions", "conclusion", "remaining", "left_running",
    "decide", "notes"], expectedTaskHash: OPEN });
  // The values are written against the hash the schema write answered.
  expect(updateBody(fetcher)).toEqual({ task: PROJECT_TASK, values: { project_summary: "# Better" }, expectedTaskHash: LATEST });
  // A new field's kind is one text or a list of them: a field group is not offered.
  fireEvent.click(screen.getByRole("button", { name: "Add a field" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Choose a field to add" }), { target: { value: "__new" } });
  const kinds = [...document.querySelector<HTMLSelectElement>("#field-def-new-kind")!.options].map(option => option.value);
  expect(kinds).toEqual(["text", "list"]);
  // One size is set; the words agents read and the most a write holds follow it as it changes.
  const size = () => document.querySelector("[data-field-size]")!.textContent;
  expect(size()).toContain("About 100 characters."); expect(size()).toContain("130 characters");
  fireEvent.change(document.querySelector("#field-def-new-chars")!, { target: { value: "60" } });
  expect(size()).toContain("\"About 60 characters.\""); expect(size()).toContain("78 characters");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  // A shipped field reads in the screen's language (agents read the shipped English); only whether it is required changes.
  expect(row("goal").textContent).toContain("Goal");
  unfold("goal");
  const editor = document.querySelector<HTMLElement>('[data-field-def="goal"]')!;
  expect(editor.textContent).toContain("This field comes with the app, so only whether it is required can be changed.");
  expect(editor.querySelectorAll("input, select, textarea")).toHaveLength(0);
  const required = document.querySelector<HTMLButtonElement>("#field-def-goal-required")!;
  expect(required.disabled).toBe(false);
  fireEvent.click(required);
  fireEvent.click(screen.getByRole("button", { name: "Save for every project" }));
  const fieldSet = await waitFor(() => { const call = fetcher.mock.calls.find(([url]: unknown[]) => String(url).includes("/api/commands/field/set")); expect(call).toBeTruthy(); return call!; });
  expect(JSON.parse(String((fieldSet[1] as RequestInit).body))).toMatchObject({ field: "goal", required: true });
  expect(JSON.parse(String((fieldSet[1] as RequestInit).body))).not.toHaveProperty("title");
});

test("Settings' Projects stay under the opened project's head until it is read, and it can be closed meanwhile", async () => {
  onTestFinished(narrowScreen(true).restore);
  let answerView = () => {};
  const read = new Promise<void>(resolve => { answerView = resolve; });
  const reply = serve([refusal(404)]).getMockImplementation()!;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url).includes("/api/task/view")) await read;
    return reply(url, init);
  });
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), goal("# Goal\n", OPEN)] }))}><SettingsHost /></TestWorkspace>);
  const go = async () => {
    act(() => useDialogStore.getState().open("settings", { tab: "projects" }));
    fireEvent.click(await screen.findByRole("button", { name: /default/ }));
    await waitFor(() => expect(useDialogStore.getState().settings).toMatchObject({ kind: "project" }));
    const kept = document.querySelector<HTMLElement>("[data-settings-column] [inert]")!;
    expect(kept.querySelector(`[data-project-row]`)).toBeTruthy();
    const names = screen.getAllByRole("heading", { level: 1 });
    expect(names.map(name => [name.textContent, !!name.closest("[inert]")])).toEqual([["default", false]]);
    return kept;
  };
  await go();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(useDialogStore.getState().settings).toBeNull());
  const kept = await go();
  await act(async () => answerView());
  await waitFor(() => expect(kept.isConnected).toBe(false));
  expect(body().value).toBe("# Goal");
});

test("the name menu opens the settings of the project in view", async () => {
  const value = tree({ tasks: [dto(), goal("# Goal\n", OPEN), project({ id: "P200", title: "Mobile rewrite", hash: OPEN })] });
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => refusal(404));
  act(() => useViewStore.getState().setProject(PROJECT_TASK));
  render(<TestWorkspace data={screenData(value)}><ProjectMenu /></TestWorkspace>);
  fireEvent.click(document.querySelector("[data-project-trigger]")!);
  fireEvent.click(await screen.findByRole("menuitem", { name: "default settings…" }));
  await waitFor(() => expect(useDialogStore.getState().settings).toMatchObject({ kind: "project", project: PROJECT_TASK }));
});

test("confirming a location save whose answer was lost keeps the Task's fields that were not sent", async () => {
  const fetcher = serve([refusal(503), written(goal("# Goal\n", OPEN))]);
  await openProject();
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Unsaved name" } });
  fireEvent.change(document.getElementById("project-location")!, { target: { value: "/work/app" } });
  fireEvent.click(save());
  await waitFor(() => expect(useWriteIntentStore.getState().entries[intentKey("/fixture", "project-location", PROJECT_TASK)]?.status).toBe("unconfirmed"));
  // The Task's fields wait while the location is unknown: nothing of them was sent.
  expect(updateCalls(fetcher)).toHaveLength(1);
  expect(updateBody(fetcher)).not.toHaveProperty("title");
  fireEvent.click(screen.getByRole("button", { name: "Check save result" }));
  await waitFor(() => expect(useWriteIntentStore.getState().entries[intentKey("/fixture", "project-location", PROJECT_TASK)]).toBeUndefined());
  expect(updateCalls(fetcher)).toHaveLength(2);
  expect(updateBody(fetcher, 1)).toEqual(updateBody(fetcher, 0));
  // The location is saved now; the name is still to be saved, and the next save sends it alone.
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Unsaved name");
  expect((document.getElementById("project-location") as HTMLInputElement).value).toBe("/work/app");
  await waitFor(() => expect(save().disabled).toBe(false));
  fireEvent.click(save());
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(3));
  expect(updateBody(fetcher, 2)).toEqual({ task: PROJECT_TASK, title: "Unsaved name", expectedTaskHash: OPEN });
});

test("the fields hold still while a save is under way, and the next save starts from the hash it answered", async () => {
  let resolve!: (response: Response) => void;
  const pending = new Promise<Response>((answer) => { resolve = answer; });
  let saves = 0, saved = false;
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (url: unknown) => {
    if (String(url).includes("/api/task/view")) return answer(saved ? viewsOf(tree({ tasks: [dto(), goal("# Goal\n", SAVED_1, { title: "Renamed" })] }))
      .find((view) => view.task.id === PROJECT_TASK) : goalView("# Goal\n", OPEN));
    if (String(url).includes("/api/commands/task/update")) return saves++ === 0 ? pending.then((response) => response.clone())
      : written(goal("# More\n", LATEST, { title: "Renamed" }));
    if (String(url).includes("/api/commands/field/list")) return answer(fieldList());
    if (String(url).includes("/api/commands/field/get")) return answer(tasksSchema());
    if (String(url).includes("/api/commands/scoped-settings/get")) return answer(scopedAnswer(PROJECT_TASK));
    if (String(url).includes("/api/commands/policy/list")) return policyServer().reply(url)!;
    return refusal(404);
  });
  await openProject();
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
  fireEvent.click(save());
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(1));
  expect(body().matches(":disabled")).toBe(true);
  expect(screen.getByLabelText("Name").matches(":disabled")).toBe(true);
  saved = true;
  resolve(written(goal("# Goal\n", SAVED_1, { title: "Renamed" })));
  await waitFor(() => expect(body().matches(":disabled")).toBe(false));
  await screen.findByText("Saved");
  // The feed brings the saved Task; the next save is read against it.
  receiveFullIndex(queryClient, { ...indexOf(tree({ tasks: [dto(), goal("# Goal\n", SAVED_1, { title: "Renamed" })] })), rev: 2 });
  await queryClient.refetchQueries();
  fireEvent.change(body(), { target: { value: "# More\n" } });
  await waitFor(() => expect(save().disabled).toBe(false));
  fireEvent.click(save());
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(2));
  expect(updateBody(fetcher, 1)).toEqual({ task: PROJECT_TASK, values: { project_summary: "# More\n" }, expectedTaskHash: SAVED_1 });
});
test("a resent save that is refused reads the latest instead of keeping the draft", async () => {
  let latest = false;
  const fetcher = serve([refusal(503), refusal(409)], () => latest ? goalView("# Other\n", LATEST) : goalView("# Goal\n", OPEN));
  await openProject();
  fireEvent.change(body(), { target: { value: "# Mine\n" } });
  fireEvent.click(save());
  const key = intentKey("/fixture", "project-settings", PROJECT_TASK);
  await waitFor(() => expect(useWriteIntentStore.getState().entries[key]?.status).toBe("unconfirmed"));
  latest = true;
  receiveFullIndex(queryClient, { ...indexOf(tree({ tasks: [dto(), goal("# Other\n", LATEST)] })), rev: 2 });
  fireEvent.click(screen.getByRole("button", { name: "Check save result" }));
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(2));
  await waitFor(() => expect(useWriteIntentStore.getState().entries[key]).toBeUndefined());
  await waitFor(() => expect(body().value).toBe("# Other"));
});
test("confirming a lost Task save keeps the refused location as typed, and its next save uses the confirmed hash", async () => {
  let confirmed = false;
  const fetcher = serve([refusal(400), refusal(503), () => { confirmed = true; return written(goal("# New\n", SAVED_1)); }, written(goal("# New\n", SAVED_1))],
    () => confirmed ? goalView("# New\n", SAVED_1) : goalView("# Goal\n", OPEN));
  await openProject();
  fireEvent.change(body(), { target: { value: "# New\n" } });
  fireEvent.change(document.getElementById("project-location")!, { target: { value: "/work/app" } });
  fireEvent.click(save());
  const key = intentKey("/fixture", "project-settings", PROJECT_TASK);
  await waitFor(() => expect(useWriteIntentStore.getState().entries[key]?.status).toBe("unconfirmed"));
  expect(updateCalls(fetcher)).toHaveLength(2);
  expect(body().matches(":disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Check save result" }));
  await waitFor(() => expect(useWriteIntentStore.getState().entries[key]).toBeUndefined());
  expect(body().value).toBe("# New\n");
  expect((document.getElementById("project-location") as HTMLInputElement).value).toBe("/work/app");
  // The location was refused: the check found only a part saved.
  expect(successToasts()).toEqual([]);
  const posts = updateCalls(fetcher);
  expect(new Headers((posts[1]![1] as RequestInit).headers).get("X-Alpacawork-Op-Id"))
    .toBe(new Headers((posts[2]![1] as RequestInit).headers).get("X-Alpacawork-Op-Id"));
  receiveFullIndex(queryClient, { ...indexOf(tree({ tasks: [dto(), goal("# New\n", SAVED_1)] })), rev: 2 });
  await queryClient.refetchQueries();
  await waitFor(() => expect(save().disabled).toBe(false));
  fireEvent.click(save());
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(4));
  expect(updateBody(fetcher, 3)).toEqual({ task: PROJECT_TASK, cwd: "/work/app", expectedTaskHash: SAVED_1 });
});

test("a field read the server does not answer (a page older than the server) is said with a retry, not left loading", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url: unknown) => {
    if (String(url).includes("/api/commands/field/get")) return new Response(JSON.stringify({ error: { code: "not_found", message: "Unknown endpoint",
      retry: "fix", reason: { kind: "unknown_endpoint" } } }), { status: 404 });
    if (String(url).includes("/api/commands/field/list")) return answer(fieldList());
    if (String(url).includes("/api/task/view")) return answer(goalView("# Goal\n", OPEN));
    return refusal(404);
  });
  useDialogStore.getState().openProject(PROJECT_TASK);
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), goal("# Goal\n", OPEN)] }))}><ProjectDialog /></TestWorkspace>);
  const failure = await screen.findByRole("alert");
  expect(within(failure).getByRole("button", { name: "Retry" })).toBeTruthy();
});

test("the settings start from a read made as they open, not a view kept from before", async () => {
  // The screen still holds the project as it was (a reload keeps earlier views); serve has it renamed since.
  const fetcher = serve([written(goal("# Goal\n", LATEST, { title: "Renamed again" }))],
    () => goalView("# Goal\n", SAVED_1, { title: "Renamed" }));
  useDialogStore.getState().openProject(PROJECT_TASK);
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), goal("# Goal\n", OPEN)] }))}><ProjectDialog /><Toaster /></TestWorkspace>);
  await waitFor(() => expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Renamed"));
  // The live feed has the renamed project too.
  receiveFullIndex(queryClient, { ...indexOf(tree({ tasks: [dto(), goal("# Goal\n", SAVED_1, { title: "Renamed" })] })), rev: 2 });
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed again" } });
  await waitFor(() => expect(save().disabled).toBe(false));
  fireEvent.click(save());
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(1));
  expect(updateBody(fetcher)).toEqual({ task: PROJECT_TASK, title: "Renamed again", expectedTaskHash: SAVED_1 });
});

test.each(['project-settings', 'project-location'] as const)('checking the save retains a %s restore refusal and input rather than consuming it as a successful read', async operation => {
  const fetcher = serve([refusal(503), problemResponse('restore_changed'), written(goal('# My goal\n', SAVED_1))]);
  await openProject();
  const field = operation === 'project-settings' ? body() : document.getElementById('project-location') as HTMLInputElement;
  const typed = operation === 'project-settings' ? '# My goal\n' : '/work/new';
  fireEvent.change(field, { target: { value: typed } });
  fireEvent.click(save());
  const key = intentKey('/fixture', operation, PROJECT_TASK);
  await waitFor(() => expect(useWriteIntentStore.getState().entries[key]?.status).toBe('unconfirmed'));
  const original = useWriteIntentStore.getState().entries[key]!;
  fireEvent.click(screen.getByRole("button", { name: "Check save result" }));
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(2));
  await waitFor(() => expect(useWriteIntentStore.getState().entries[key]?.status).toBe('refused'));
  expect(useWriteIntentStore.getState().entries[key]).toMatchObject({ operationId: original.operationId, payload: original.payload, failure: { code: 'restore_changed' } });
  expect(field.value).toBe(typed); await screen.findByText(/This earlier operation is no longer available after a recovery or update/);
  await waitFor(() => expect(save().disabled).toBe(false)); fireEvent.click(save());
  await waitFor(() => expect(updateCalls(fetcher)).toHaveLength(3));
  const calls = updateCalls(fetcher), first = new Headers(calls[0]![1]?.headers), checked = new Headers(calls[1]![1]?.headers);
  expect(calls[1]![1]?.body).toBe(calls[0]![1]?.body); expect([...checked]).toEqual([...first]);
  expect(new Headers(calls[2]![1]?.headers).get('X-Alpacawork-Op-Id')).not.toBe(original.operationId);
});

test("a project follows the workspace until it decides a setting itself; its choices are saved together against the revision read", async () => {
  const fetcher = serve([written(goal("# Goal\n", SAVED_1))]);
  await openProject();
  const field = (key: string) => document.querySelector<HTMLSelectElement>(`[data-scoped-setting="${key}"]`)!;
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Behavior" }), { button: 0, ctrlKey: false });
  await waitFor(() => expect(field("automations.edit_approval")).not.toBeNull());
  const origin = (key: string) => field(key).closest("[data-slot=setting-row]")!.querySelector("[data-setting-origin]");
  /** What the line says, without the unseen words that hold its height. */
  const said = (key: string) => origin(key)?.querySelector(":scope > :not([aria-hidden])")?.textContent;
  // The control shows the value in effect; a value of the global settings needs no word.
  expect(field("automations.edit_approval").value).toBe("auto");
  expect(origin("automations.edit_approval")).toBeNull();
  expect(field("automations.edit_approval").hasAttribute("data-scoped-own")).toBe(false);
  expect(reasonField()).toBeNull();
  fireEvent.change(field("automations.edit_approval"), { target: { value: "manual" } });
  expect(field("automations.edit_approval").hasAttribute("data-scoped-own")).toBe(true);
  expect(said("automations.edit_approval")).toBe("Overridden Global: AutomaticReset");
  // The global value can be the project's own too: it then stays when the global one changes.
  fireEvent.change(field("automations.edit_approval"), { target: { value: "auto" } });
  expect(said("automations.edit_approval")).toBe("Overridden Same as globalReset");
  fireEvent.click(screen.getByRole("button", { name: /^Reset "/ }));
  expect(origin("automations.edit_approval")).toBeNull();
  fireEvent.change(field("automations.edit_approval"), { target: { value: "manual" } });
  expect(reasonField()).not.toBeNull();
  // A limit shows the number it follows. Emptied it follows again, and shows that number once the box is left.
  const limit = document.getElementById("project-limits-automatic_per_placement") as HTMLInputElement;
  expect(limit.value).toBe("20");
  fireEvent.change(limit, { target: { value: "5" } });
  expect(said("limits.automatic_per_placement")).toContain("Global: 20 requests");
  fireEvent.change(limit, { target: { value: "" } });
  expect(limit.value).toBe("");
  expect(origin("limits.automatic_per_placement")).toBeNull();
  fireEvent.blur(limit);
  expect(limit.value).toBe("20");
  fireEvent.change(limit, { target: { value: "-1" } });
  // From another tab, the save row's hint opens Behavior with the field to fix in focus.
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Notifications" }), { button: 0, ctrlKey: false });
  await waitFor(() => expect(field("push.done")).not.toBeNull());
  fireEvent.click(document.querySelector("[data-project-fix]")!);
  await waitFor(() => expect(document.activeElement?.id).toBe(limit.id));
  fireEvent.change(document.activeElement!, { target: { value: "0" } });
  expect(document.querySelector("[data-project-fix]")).toBeNull();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Notifications" }), { button: 0, ctrlKey: false });
  await waitFor(() => expect(field("push.done")).not.toBeNull());
  fireEvent.change(field("push.done"), { target: { value: "true" } });
  fireEvent.change(reasonField()!, { target: { value: "  Review project updates  " } });
  expect(save().disabled).toBe(false);
  fireEvent.click(save());
  await waitFor(() => expect(fetcher.scoped.sets).toHaveLength(1));
  expect(fetcher.scoped.sets[0]).toEqual({ project: PROJECT_TASK, expectedRevision: 0, reason: "Review project updates",
    values: { "automations.edit_approval": "manual", "limits.automatic_per_placement": 0, "push.done": true } });
  expect(updateCalls(fetcher)).toHaveLength(0);
  await screen.findByText("Saved");
  // Handing a setting back to the workspace sends null, against the revision the save answered.
  fireEvent.click(screen.getByRole("button", { name: 'Reset "When a task is done" to its inherited value' }));
  expect(document.activeElement).toBe(field("push.done"));
  // What a saved setting goes back to shows at once; until it is saved, the row can take the reset back.
  expect(said("push.done")).toBe("Resets on saveUndo");
  fireEvent.click(within(origin("push.done") as HTMLElement).getByRole("button", { name: "Undo" }));
  expect(said("push.done")).toContain("Overridden");
  fireEvent.click(screen.getByRole("button", { name: 'Reset "When a task is done" to its inherited value' }));
  fireEvent.click(save());
  await waitFor(() => expect(fetcher.scoped.sets[1]).toEqual({ project: PROJECT_TASK, expectedRevision: 1, values: { "push.done": null } }));
});

test("a setting overridden elsewhere while its settings are open does not say a reset waits for a save", async () => {
  const fetcher = serve([written(goal("# Goal\n", SAVED_1))]);
  useDialogStore.getState().openProject(PROJECT_TASK);
  const data = screenData(tree({ tasks: [dto(), goal("# Goal\n", OPEN)] }));
  const screenOf = (shown: typeof data) => <TestWorkspace data={shown}><ProjectDialog /><Toaster /></TestWorkspace>;
  const { rerender } = render(screenOf(data));
  await waitFor(() => expect(body()?.value).toBe("# Goal"));
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Notifications" }), { button: 0, ctrlKey: false });
  const row = () => document.querySelector('[data-scoped-setting="push.done"]')?.closest("[data-slot=setting-row]");
  await waitFor(() => expect(row()).toBeTruthy());
  fetcher.scoped.reply("/api/commands/scoped-settings/set", { body: JSON.stringify({ project: PROJECT_TASK, expectedRevision: 0, values: { "push.done": true } }) });
  const reads = () => fetcher.mock.calls.filter(([url]: unknown[]) => String(url).includes("/api/commands/scoped-settings/get")).length;
  const before = reads();
  rerender(screenOf({ ...data, info: { ...data.info, scopedSettingsRevisions: { [PROJECT_TASK]: 1 } } }));
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
  await act(async () => { await new Promise(done => setTimeout(done)); });
  expect(row()!.querySelector("[data-setting-origin]")).toBeNull();
  expect(save().disabled).toBe(true);
});

test("what is typed in a project's settings and the tab it is on stay when the screen turns narrow and wide again", async () => {
  serve([written(goal("# Goal\n", OPEN))]);
  const width = narrowScreen(false);
  try {
    useDialogStore.getState().openProject(PROJECT_TASK);
    render(<TestWorkspace data={screenData(tree({ tasks: [dto(), goal("# Goal\n", OPEN)] }))}><Workbench /></TestWorkspace>);
    await waitFor(() => expect(body()?.value).toBe("# Goal"));
    fireEvent.change(body(), { target: { value: "# Unsaved" } });
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Behavior" }), { button: 0 });
    for (const narrow of [true, false]) {
      width.set(narrow);
      expect(document.querySelectorAll("[data-settings-column]")).toHaveLength(1);
      expect(document.querySelector("[data-settings-column]")!.closest("[data-inbox]")!.getAttribute("data-inbox")).toBe(narrow ? "sheet" : "columns");
      expect(screen.getByRole("tab", { name: "Behavior" }).getAttribute("aria-selected")).toBe("true");
      expect(body().value).toBe("# Unsaved");
    }
  } finally { width.restore(); }
});

test("the parent is chosen among the projects not inside it, shows what it passes on before the save, and is moved in a write of its own", async () => {
  const web = goal("", SAVED_1, { id: "P7", parentId: PROJECT_TASK, title: "Inside" });
  const other = goal("", SAVED_1, { id: "P8", parentId: null, title: "Other" });
  const value = () => tree({ tasks: [dto(), goal("# Goal\n", OPEN), web, other] });
  const update = serve([written(goal("# Goal\n", LATEST, { title: "Renamed", parentId: "P8" }))]);
  const base = update.getMockImplementation()!;
  const moves: unknown[] = [];
  update.mockImplementation(async (url, init) => {
    if (!String(url).includes("/api/commands/task/move")) return base(url, init);
    moves.push(JSON.parse(String(init!.body)));
    return refusal(409);
  });
  const shown = screenData(value());
  const data = { ...shown, info: { ...shown.info, projects: shown.info.projects.map(each => each.id === "P8" ? { ...each, cwd: "/srv/other" } : each) } };
  useDialogStore.getState().openProject(PROJECT_TASK);
  render(<TestWorkspace data={data}><ProjectDialog /><Toaster /></TestWorkspace>);
  await waitFor(() => expect(body()?.value).toBe("# Goal"));
  const parent = screen.getByLabelText("Parent project") as HTMLSelectElement;
  expect([...parent.options].map(({ value }) => value)).toEqual(["none", "P8"]);
  expect([parent.value, save().disabled]).toEqual(["none", true]);

  fireEvent.change(parent, { target: { value: "P8" } });
  expect(screen.getByText(/\/srv\/other/)).toBeTruthy();
  expect(document.querySelector("[data-project-save]")!.textContent).toContain("Parent project");
  fireEvent.change(parent, { target: { value: "none" } });
  expect(save().disabled).toBe(true);

  // Refused, nothing after it is written and the choice stays.
  fireEvent.change(parent, { target: { value: "P8" } });
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
  fireEvent.click(save());
  await waitFor(() => expect(moves).toEqual([{ task: PROJECT_TASK, parent: "P8", expectedTaskHash: OPEN }]));
  await waitFor(() => expect(document.querySelector("[data-project-save] [role=alert]")).toBeTruthy());
  expect([parent.value, updateCalls(update).length]).toEqual(["P8", 0]);
});

const GONE = /can no longer be chosen/;
const parentRow = () => document.getElementById("project-parent")!.closest("[data-slot=setting-row]")!;

test("a parent archived after it was chosen is said at its field, passes nothing on and holds the save until another is chosen", async () => {
  const other = goal("", SAVED_1, { id: "P8", parentId: null, title: "Other" }), third = goal("", SAVED_1, { id: "P9", parentId: null, title: "Third" });
  serve([]);
  const shown = screenData(tree({ tasks: [dto(), goal("# Goal\n", OPEN), other, third] }));
  const listing = (ids: string[]) => ({ ...shown, info: { ...shown.info, projects: shown.info.projects.filter(({ id }) => ids.includes(id)).map(each => each.id === "P8" ? { ...each, cwd: "/srv/other" } : each) } });
  const screenOf = (ids: string[]) => <TestWorkspace data={listing([PROJECT_TASK, ...ids])}><ProjectDialog /><Toaster /></TestWorkspace>;
  useDialogStore.getState().openProject(PROJECT_TASK);
  const { rerender } = render(screenOf(["P8", "P9"]));
  await waitFor(() => expect(body()?.value).toBe("# Goal"));
  const location = () => document.getElementById("project-location")!.closest("[data-slot=setting-row]")!.textContent;
  const atTop = location();
  const parent = () => document.getElementById("project-parent") as HTMLSelectElement;
  fireEvent.change(parent(), { target: { value: "P8" } });
  expect(location()).toContain("/srv/other");
  rerender(screenOf(["P9"]));
  expect([parent().value, parent().getAttribute("aria-invalid"), save().disabled]).toEqual(["P8", "true", true]);
  expect(parentRow().textContent).toMatch(GONE);
  expect(location()).toBe(atTop);
  // From another tab, the save row's hint comes back to the field.
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Notifications" }), { button: 0, ctrlKey: false });
  fireEvent.click(document.querySelector("[data-project-fix]")!);
  await waitFor(() => expect(document.activeElement).toBe(parent()));
  fireEvent.change(parent(), { target: { value: "P9" } });
  expect([parent().value, save().disabled]).toEqual(["P9", false]);
  expect(parentRow().textContent).not.toMatch(GONE);
});

test("a parent the server refuses as archived is said at its field, and another can be saved", async () => {
  const other = goal("", SAVED_1, { id: "P8", parentId: null, title: "Other" }), third = goal("", SAVED_1, { id: "P9", parentId: null, title: "Third" });
  const fetcher = serve([]);
  const base = fetcher.getMockImplementation()!;
  const moves: string[] = [];
  fetcher.mockImplementation(async (url, init) => {
    if (!String(url).includes("/api/commands/task/move")) return base(url, init);
    moves.push((JSON.parse(String(init!.body)) as { parent: string }).parent);
    return moves.length > 1 ? written(goal("# Goal\n", SAVED_1, { parentId: "P9" }))
      : new Response(JSON.stringify({ error: { code: "invalid_input", message: "P8 is archived", retry: "fix", reason: { kind: "validation_error" },
        issues: [{ path: "parent", code: "parent_unavailable", message: "P8 is archived" }] } }), { status: 400, headers: { "Content-Type": "application/json" } });
  });
  useDialogStore.getState().openProject(PROJECT_TASK);
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), goal("# Goal\n", OPEN), other, third] }))}><ProjectDialog /><Toaster /></TestWorkspace>);
  await waitFor(() => expect(body()?.value).toBe("# Goal"));
  fireEvent.change(document.getElementById("project-parent")!, { target: { value: "P8" } });
  fireEvent.click(save());
  await waitFor(() => expect(parentRow().textContent).toMatch(GONE));
  expect(document.querySelector("[data-project-save] [role=alert]")).toBeNull();
  fireEvent.change(document.getElementById("project-parent")!, { target: { value: "P9" } });
  expect(parentRow().textContent).not.toMatch(GONE);
  fireEvent.click(save());
  await screen.findByText("Saved");
  expect(moves).toEqual(["P8", "P9"]);
});

test("a move and a new name are saved together, the name against the move's hash", async () => {
  const other = goal("", SAVED_1, { id: "P8", parentId: null, title: "Other" });
  const fetcher = serve([written(goal("# Goal\n", LATEST, { title: "Renamed", parentId: "P8" }))]);
  const base = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => String(url).includes("/api/commands/task/move")
    ? written(goal("# Goal\n", SAVED_1, { parentId: "P8" })) : base(url, init));
  useDialogStore.getState().openProject(PROJECT_TASK);
  render(<TestWorkspace data={screenData(tree({ tasks: [dto(), goal("# Goal\n", OPEN), other] }))}><ProjectDialog /><Toaster /></TestWorkspace>);
  await waitFor(() => expect(body()?.value).toBe("# Goal"));
  fireEvent.change(screen.getByLabelText("Parent project"), { target: { value: "P8" } });
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
  fireEvent.click(save());
  await screen.findByText("Saved");
  expect(updateBody(fetcher)).toEqual({ task: PROJECT_TASK, title: "Renamed", expectedTaskHash: SAVED_1 });
  expect(save().disabled).toBe(true);
});
