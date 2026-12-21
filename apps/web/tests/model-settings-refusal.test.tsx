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
import { orderKey, policyKey } from "../src/features/panels/model-draft";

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
    reason: "seed",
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
  const globalPolicy = rowView(policyKey(null), 1, { works: ["Build"], exclude: [], efforts: [] });
  const defaultOrder = rowView(orderKey(null, "*"), 2, {
    prefix: [{ agent: "claude", values: { model: "opus", effort: "high" } }],
    exclude: [],
    preferTo: [],
  });
  const coordinatorOrder = rowView(orderKey(null, "coordinator"), 3, {
    prefix: [{ agent: "claude", values: { model: "sonnet", effort: "low" } }],
    exclude: [],
    preferTo: [],
  });
  const projectWorkOrder = rowView(orderKey(PROJECT_TASK, "make", "Build"), 4, {
    prefix: [{ agent: "claude", values: { model: "sonnet", effort: "high" } }],
    exclude: [],
    preferTo: [],
  });
  return { globalPolicy, defaultOrder, coordinatorOrder, projectWorkOrder };
}

function mockModelsApi(options: {
  coordinatorAvailable?: boolean;
  onSet: (body: { changes: Array<{ key: ModelRuleKey; content?: unknown }> }) => Response;
}) {
  const { globalPolicy, defaultOrder, coordinatorOrder, projectWorkOrder } = makeModelRows();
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
        ? [globalPolicy, defaultOrder, coordinatorOrder, projectWorkOrder]
        : [globalPolicy, defaultOrder, coordinatorOrder];
      return answer({
        rows,
        editor: {
          targets: [],
          previews: [
            { key: orderKey(null, "*"), first: available },
            { key: orderKey(null, "coordinator"), first: coordinatorFirst },
            { key: orderKey(scope, "make", "Build"), first: available },
            { key: orderKey(scope, "review", "Build"), first: available },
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
          key: policyKey(null),
          detail: { kind: "work_in_use", work: "Build", reference: orderKey(PROJECT_TASK, "make", "Build") },
        });
      }
      return answer({ rows: [], hidden: [], changeId: "saved-1" });
    },
  });

  await act(async () => { await activateLocale("en"); });
  await openModelsTab();

  fireEvent.click(screen.getByRole("button", { name: /^Build/ }));
  fireEvent.click(screen.getByRole("button", { name: "Delete this work type" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Change reason (required)" }), { target: { value: "Drop Build" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

  await waitFor(() => {
    const text = screen.getByRole("alert").textContent ?? "";
    expect(text).toContain("Build");
    expect(text).toContain("Alpha");
    expect(text).toContain("Creation");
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
  await waitFor(() => expect(screen.getByRole("button", { name: "Clear this order" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Clear this order" }));
  fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

  await waitFor(() => expect(bodies).toHaveLength(2));
  expect(bodies[1]!.changes.map((c) => c.key)).toEqual(
    expect.arrayContaining([policyKey(null), orderKey(PROJECT_TASK, "make", "Build")]),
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

test("an edit with no reason can still press Save, which points to the reason instead of sending", async () => {
  const bodies: unknown[] = [];
  mockModelsApi({ onSet: (body) => { bodies.push(body); return answer({ rows: [], hidden: [], changeId: "saved-3" }); } });

  await act(async () => { await activateLocale("en"); });
  await openModelsTab();

  fireEvent.click(screen.getByRole("button", { name: /^Default AI/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /Fixed order/ }));
  const save = screen.getByRole("button", { name: /^Save$/ });
  expect((save as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(save);

  const reason = screen.getByRole("textbox", { name: "Change reason (required)" });
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Enter a reason for the change to save."));
  expect(document.activeElement).toBe(reason);
  expect(reason.getAttribute("aria-invalid")).toBe("true");
  expect(bodies).toHaveLength(0);

  fireEvent.change(reason, { target: { value: "Pin default" } });
  fireEvent.click(save);
  await waitFor(() => expect(bodies).toHaveLength(1));
});
