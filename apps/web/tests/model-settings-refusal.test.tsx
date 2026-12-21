import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, expect, test, vi } from "vitest";
import { checkAgentsText } from "@alpacawork/contract/config-yaml";
import { defaultUiLocale, uiLocales } from "@alpacawork/core/ui-language";
import { activateLocale, i18n } from "@alpacawork/i18n";
import type { ModelRuleKey, ModelRuleView } from "@alpacawork/contract";
import { SettingsDialog } from "./settings-fixture";
import { Toaster } from "../src/components/ui/toaster";
import { useDialogStore } from "../src/state/dialog-store";
import { TestWorkspace, dto, project, screenData, serverSettingsFixture, tree, PROJECT_TASK } from "./fixtures";
import { answer, setupForms } from "./forms-fixture";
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
    exclude: [],
    preferTo: [],
  });
  const coordinatorOrder = rowView(modelOrderKey(null, null, null, true), 3, {
    prefix: [{ agent: "claude", values: { model: "sonnet", effort: "low" } }],
    exclude: [],
    preferTo: [],
  });
  const projectWorkOrder = rowView(modelOrderKey(PROJECT_TASK, "W1"), 4, {
    prefix: [{ agent: "claude", values: { model: "sonnet", effort: "high" } }],
    exclude: [],
    preferTo: [],
  });
  return { globalRow, defaultOrder, coordinatorOrder, projectWorkOrder };
}

function mockModelsApi(options: {
  coordinatorAvailable?: boolean;
  nextWork?: () => string;
  onSet: (body: { changes: Array<{ key: ModelRuleKey; content?: unknown }> }) => Response;
}) {
  const { globalRow, defaultOrder, coordinatorOrder, projectWorkOrder } = makeModelRows();
  const available = { agent: "claude", effective: { agent: "claude", model: "opus", effort: "high" } };
  const coordinatorFirst = options.coordinatorAvailable === false
    ? null
    : { agent: "claude", effective: { agent: "claude", model: "sonnet", effort: "low" } };

  return vi.spyOn(globalThis, "fetch").mockImplementation(async (url: unknown, init?: RequestInit) => {
    const href = String(url);
    if (href.includes("/api/commands/config/get") || href.includes("/api/commands/config/inspect")) return answer(serverSettings());
    if (href.includes("/api/update/status")) return answer({ kind: "unmanaged" });
    if (href.includes("/api/telemetry/status")) return answer({ state: "blocked", blockedBy: "test", id: "00000000-0000-4000-8000-000000000000", digest: null });
    if (href.includes("/api/environment-file")) return answer({ path: "/fixture-home/.config/alpacawork/env", state: "absent", applied: 0, skipped: [] });
    if (href.includes("/api/commands/model/rules/get")) return answer({ rows: [], history: [] });
    if (href.includes("/api/commands/model/rules/list")) {
      const parsed = new URL(href, "http://localhost");
      const scope = parsed.searchParams.get("project");
      const rows = scope === PROJECT_TASK
        ? [globalRow, defaultOrder, coordinatorOrder, projectWorkOrder]
        : [globalRow, defaultOrder, coordinatorOrder];
      return answer({
        rows,
        editor: {
          nextWork: options.nextWork?.() ?? "W2",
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

async function openModelsTab() {
  const data = screenData(tree({ tasks: [dto(), project({ id: PROJECT_TASK, title: "Alpha" })] }));
  useDialogStore.getState().open("settings", { tab: "models" });
  render(<TestWorkspace data={data}><SettingsDialog /><Toaster /></TestWorkspace>);
  await waitFor(() => expect(screen.getByRole("button", { name: /^Default AI/ })).toBeTruthy());
}

test("work_in_use refusal names the work and reference across all 5 locales, keeps drafts, and lets the user clear and re-save", async () => {
  const bodies: Array<{ changes: Array<{ key: ModelRuleKey; content?: unknown }> }> = [];
  let attempt = 0;
  mockModelsApi({
    onSet: (body) => {
      bodies.push(body);
      attempt += 1;
      if (attempt === 1) {
        return problemResponse("invalid_input", 'Cannot remove work type "Build"', {
          key: buildRow,
          detail: { kind: "work_in_use", work: "W1", overrides: [modelOrderKey(PROJECT_TASK, "W1")] },
        });
      }
      return answer({ rows: [], hidden: [], changeId: "saved-1" });
    },
  });

  await act(async () => { await activateLocale("en"); });
  await openModelsTab();

  fireEvent.click(screen.getByRole("button", { name: /^Build/ }));
  fireEvent.click(screen.getByRole("button", { name: "Delete this row" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Change reason (required)" }), { target: { value: "Drop Build" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

  await waitFor(() => {
    const text = screen.getByRole("alert").textContent ?? "";
    expect(text).toContain("Build");
    expect(text).toContain("Alpha");
    expect(text).toContain("Your drafts have been kept.");
  });

  // All 5 locales interpolate the work type and reference without leaking keys.
  for (const locale of uiLocales) {
    await act(async () => { await activateLocale(locale); });
    const text = screen.getByRole("alert").textContent ?? "";
    expect(text).toContain("Build");
    expect(text).toContain("Alpha");
    expect(text).not.toContain("models.");
  }
  await act(async () => { await activateLocale("en"); });

  // The user was navigated to Alpha where Build remains visible so its override can be cleared while keeping the Global deletion draft.
  await waitFor(() => expect(screen.getByRole("button", { name: /Clear this order|Revert to Global/ })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: /Clear this order|Revert to Global/ }));
  expect(bodies[0]).toMatchObject({ reason: "Drop Build" });
  fireEvent.click(screen.getByRole("checkbox", { name: "Enter a reason for each row" }));
  const reasons = screen.getAllByRole("textbox", { name: /›/ });
  expect(reasons).toHaveLength(2);
  fireEvent.change(reasons[0]!, { target: { value: "Drop Build" } });
  expect((screen.getByRole("button", { name: /^Save$/ }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(reasons[1]!, { target: { value: "Remove the override" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

  await waitFor(() => expect(bodies).toHaveLength(2));
  expect(bodies[1]).not.toHaveProperty("reason");
  expect(bodies[1]!.changes).toMatchObject([{ reason: "Drop Build" }, { reason: "Remove the override" }]);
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

  fireEvent.click(screen.getByRole("button", { name: /^Coordinator AI/ }));
  const fixedCheckbox = screen.getByRole("checkbox", { name: /Fixed order/ });
  fireEvent.click(fixedCheckbox);
  fireEvent.change(screen.getByRole("textbox", { name: "Change reason (required)" }), { target: { value: "Pin coordinator" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

  await waitFor(() => {
    const text = screen.getByRole("alert").textContent ?? "";
    expect(text).toContain("Global › Coordinator AI");
    expect(text).toContain("AI priority order");
    expect(text).toContain("Default AI");
    expect(text).toContain("Your drafts have been kept.");
  });
  expect(screen.getByRole("button", { name: "Go to the row" })).toBeTruthy();

  // Fix by unchecking fixed order and re-saving with the kept draft reason.
  fireEvent.click(fixedCheckbox);
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

  await waitFor(() => expect(bodies).toHaveLength(2));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

test("unedited unavailable rows omit the Available AI prefix while only edited rows show Draft", async () => {
  mockModelsApi({
    coordinatorAvailable: false,
    onSet: () => answer({ rows: [], hidden: [], changeId: "unused" }),
  });

  await act(async () => { await activateLocale("en"); });
  await openModelsTab();

  const defaultHeading = screen.getByRole("button", { name: /^Default AI/ });
  const coordinatorHeading = screen.getByRole("button", { name: /^Coordinator AI/ });
  expect(defaultHeading.textContent).toContain("Available AI");
  expect(coordinatorHeading.textContent).toContain("No AI available");
  expect(coordinatorHeading.textContent).not.toContain("Available AI");

  // Edit only Default AI and collapse it: Draft appears only on Default AI, not on Coordinator AI.
  fireEvent.click(defaultHeading);
  fireEvent.click(screen.getByRole("checkbox", { name: /Fixed order/ }));
  fireEvent.click(defaultHeading);

  expect(defaultHeading.textContent).toContain("Draft");
  expect(coordinatorHeading.textContent).not.toContain("Draft");
  expect(coordinatorHeading.textContent).not.toContain("Available AI");
  expect(coordinatorHeading.textContent).toContain("No AI available");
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
  const add = () => screen.getByRole("button", { name: "+ Add row", exact: true });
  const name = () => screen.getByRole("textbox", { name: "Row name" });
  fireEvent.click(add());
  fireEvent.change(name(), { target: { value: "Publish" } });
  fireEvent.click(add());
  fireEvent.click(screen.getByRole("button", { name: "Add a row inside" }));
  const names = screen.getAllByRole("textbox", { name: "Row name" });
  fireEvent.change(names.at(-1)!, { target: { value: "Release notes" } });
  fireEvent.click(screen.getAllByRole("button", { name: "+ Add row", exact: true }).at(-1)!);
  const reason = screen.getByRole("textbox", { name: "Change reason (required)" });
  fireEvent.change(reason, { target: { value: "Add a publication workflow" } });
  const save = screen.getByRole("button", { name: "Save", exact: true }) as HTMLButtonElement;
  fireEvent.click(save);
  expect((await screen.findByRole("alert")).textContent).toContain("Reload the settings before saving again.");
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
